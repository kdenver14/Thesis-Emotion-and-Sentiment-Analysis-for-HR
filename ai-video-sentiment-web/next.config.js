import "./src/env.js";

/** @type {import("next").NextConfig} */
const config = {
  // iCloud skips names ending in .nosync, so build output isn't synced.
  distDir: ".next.nosync",
};

export default config;
