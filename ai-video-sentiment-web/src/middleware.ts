import { auth } from "./server/auth";

// Only checks that someone is signed in. Edge can't read the current role, so role gates live in the pages.
export default auth((req) => {
  if (!req.auth) {
    return Response.redirect(new URL("/login", req.nextUrl.origin));
  }
});

export const config = {
  matcher: [
    "/",
    "/upload",
    "/dashboard/:path*",
    "/employees/:path*",
    "/admin/:path*",
    "/reports",
    "/set-password",
  ],
};
