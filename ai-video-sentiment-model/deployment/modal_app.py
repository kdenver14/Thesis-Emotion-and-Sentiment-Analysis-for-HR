"""Modal GPU deployment. inference.py and models.py run unchanged under requirements.lock."""

import hashlib
import hmac
import json
import os
import tempfile

import modal
from fastapi import Header, HTTPException

REQ_LOCK = "requirements.lock"
WEIGHTS_DIR = "/weights"
# A presigned GET can't cap the size, so cap the download here.
MAX_VIDEO_BYTES = 3 * 1024 * 1024 * 1024
DOWNLOAD_CHUNK = 1024 * 1024

weights = modal.Volume.from_name("sentiment-weights", create_if_missing=True)
hf_secret = modal.Secret.from_name("huggingface")  # HF_TOKEN for pyannote
auth_secret = modal.Secret.from_name(
    "inference-auth"
)


def _prefetch_models() -> None:
    """Bake the models into the image so cold starts don't download ~600 MB. pyannote is best effort."""
    import cv2  # noqa: F401 - validates libGL.so.1 at BUILD, not runtime
    import whisper
    from transformers import AutoTokenizer

    whisper.load_model("base")
    AutoTokenizer.from_pretrained("bert-base-uncased")

    token = os.environ.get("HF_TOKEN")
    if token:
        try:
            from pyannote.audio import Pipeline

            Pipeline.from_pretrained(
                "pyannote/speaker-diarization-3.1", use_auth_token=token
            )
        except Exception as exc:  # noqa: BLE001 - build must not hard-fail here
            print(f"[build] pyannote prefetch skipped: {exc}")


# --no-deps against the lock so no pinned package can move.
image = (
    modal.Image.debian_slim(python_version="3.12")
    # OpenCV needs libgl1 and libglib2.0-0, debian_slim ships neither.
    .apt_install("ffmpeg", "git", "libgl1", "libglib2.0-0")
    .add_local_file(REQ_LOCK, f"/tmp/{REQ_LOCK}", copy=True)
    .run_commands(
        # setuptools 81 dropped pkg_resources, which some locked sdists still import.
        "pip install --upgrade pip 'setuptools<81' wheel",
        f"pip install --no-deps --no-build-isolation -r /tmp/{REQ_LOCK}",
        # The lock comes from macOS and misses torch's CUDA wheels. -c keeps every pin fixed while pip adds them.
        f"pip install -c /tmp/{REQ_LOCK} -r /tmp/{REQ_LOCK}",
        f"pip install -c /tmp/{REQ_LOCK} modal",
    )
    .run_function(_prefetch_models, secrets=[hf_secret])
    .add_local_python_source("inference", "models")
)

app = modal.App("sentiment-inference")


def _sign(body: bytes, secret: str) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def _post_callback(url: str, payload: dict, secret: str) -> None:
    """Sign the exact bytes that get POSTed."""
    import requests

    body = json.dumps(payload, separators=(",", ":")).encode()
    requests.post(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "X-Inference-Signature": _sign(body, secret),
        },
        timeout=30,
    )


def _download(video_url: str, suffix: str) -> str:
    import requests

    tmp = tempfile.NamedTemporaryFile(suffix=suffix, delete=False)
    total = 0
    try:
        with requests.get(video_url, stream=True, timeout=120) as resp:
            resp.raise_for_status()
            for chunk in resp.iter_content(DOWNLOAD_CHUNK):
                total += len(chunk)
                if total > MAX_VIDEO_BYTES:
                    raise ValueError("Video exceeds the 3 GB limit")
                tmp.write(chunk)
        return tmp.name
    except requests.RequestException as exc:
        # requests' error text contains the presigned URL and this message is shown
        # in the UI, so never put exc in it.
        status = getattr(exc.response, "status_code", None)
        detail = f"HTTP {status}" if status else type(exc).__name__
        raise RuntimeError(f"Video download failed: {detail}") from None
    finally:
        tmp.close()


@app.cls(
    gpu="T4",
    image=image,
    volumes={WEIGHTS_DIR: weights},
    secrets=[hf_secret, auth_secret],
    min_containers=0,
    scaledown_window=1800,
    # A 20 minute video can take over an hour. Keep GET_URL_TTL in r2.ts at
    # least 2x this plus queue time.
    timeout=10800,
    max_containers=3,
    retries=1,
)
@modal.concurrent(max_inputs=1)  # the models share one GPU and aren't thread-safe
class Inference:
    @modal.enter()
    def load(self) -> None:
        os.environ["MODEL_DIR"] = WEIGHTS_DIR
        from inference import load_model

        self.model_dict = load_model(WEIGHTS_DIR)

    @modal.method()
    def run_inference(self, job: dict) -> None:
        from inference import predict_fn

        session_id = job["sessionId"]
        callback_url = job["callbackUrl"]
        secret = os.environ["INFERENCE_CALLBACK_SECRET"]
        video_path = None
        try:
            video_path = _download(job["videoUrl"], job.get("ext", ".mp4"))
            result = predict_fn({"video_path": video_path}, self.model_dict)
            _post_callback(
                callback_url,
                {"sessionId": session_id, "status": "completed", "result": result},
                secret,
            )
        except Exception as exc:  # noqa: BLE001 - report failure, never crash silently
            _post_callback(
                callback_url,
                {"sessionId": session_id, "status": "failed", "error": str(exc)},
                secret,
            )
        finally:
            if video_path and os.path.exists(video_path):
                os.remove(video_path)


# Cheap CPU function, so a trigger doesn't boot a T4.
@app.function(image=image, secrets=[auth_secret])
@modal.fastapi_endpoint(method="POST")
def trigger(job: dict, authorization: str = Header(default="")):
    expected = os.environ["MODAL_TRIGGER_TOKEN"]
    token = authorization.removeprefix("Bearer ").strip()
    if not hmac.compare_digest(token, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
    for key in ("sessionId", "videoUrl", "callbackUrl"):
        if not job.get(key):
            raise HTTPException(status_code=400, detail=f"Missing {key}")
    Inference().run_inference.spawn(job)
    return {"queued": True}
