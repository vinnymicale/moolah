import { NextResponse, type NextRequest } from "next/server";

const DEMO_MODE = process.env.DEMO_MODE === "true";

// Routes that are blocked entirely in demo mode
const DEMO_BLOCKED = [
  "/api/plaid/",
  "/api/chat",
  "/api/backup",
  "/api/auth/auto-signin",
];

const HTTPS_ONLY = "max-age=31536000";

/**
 * Tells browsers to use https for this site from now on. Only when it is served
 * that way: on a plain http home server it would lock everyone out. Read per
 * request because the Docker image is built before AUTH_URL is known.
 */
function withHttpsOnly(res: NextResponse): NextResponse {
  if (process.env.AUTH_URL?.startsWith("https://")) {
    res.headers.set("Strict-Transport-Security", HTTPS_ONLY);
  }
  return res;
}

export function proxy(req: NextRequest) {
  return withHttpsOnly(DEMO_MODE ? demoResponse(req) : NextResponse.next());
}

function demoResponse(req: NextRequest): NextResponse {
  const { pathname } = req.nextUrl;

  // Block routes that require real DB access or expose sensitive data
  const blocked = DEMO_BLOCKED.some((prefix) => pathname.startsWith(prefix));
  if (blocked) {
    return NextResponse.json({ error: "Not available in demo mode." }, { status: 403 });
  }

  // Redirect sign-in to home — demo needs no auth
  if (pathname.startsWith("/signin")) {
    return NextResponse.redirect(new URL("/", req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/:path*",
    "/signin",
  ],
};
