import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { exchangeCode, githubUser } from "./github-oauth";
import { createPkcePair, getUpstreamAuthorizeUrl } from "./upstream-oauth";

export const Props = z.object({ githubToken: z.string().min(1), login: z.string() });
export type Props = z.infer<typeof Props>;

declare global {
  interface Env {
    OAUTH_PROVIDER: OAuthHelpers;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    GITHUB_SERVER_TOKEN: string;
  }
}

const UpstreamData = z.object({ verifier: z.string() });

export const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname === "/authorize" && req.method === "GET") return await showConsent(req, env);
      if (url.pathname === "/authorize" && req.method === "POST") return await decide(req, env);
      if (url.pathname === "/callback") return await callback(req, env);
      if (url.pathname === "/") return Response.redirect("https://earlydays.dev/#how", 302);
      return new Response("Not found", { status: 404 });
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
        return new Response(`${message} Start the connection again from your app.`, {
          status: 400,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      throw error;
    }
  },
};

async function showConsent(req: Request, env: Env) {
  const oauth = env.OAUTH_PROVIDER;
  const request = await oauth.parseAuthRequest(req);
  const details = await oauth.describeConsent(request);
  const consent = await oauth.beginConsent(request);
  consent.headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(consentPage(details, consent.handle), { headers: consent.headers });
}

async function decide(req: Request, env: Env) {
  const oauth = env.OAUTH_PROVIDER;
  const form = await req.formData();
  const handle = String(form.get("handle"));
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(req, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(req, handle);
  const { verifier, challenge } = await createPkcePair();
  const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
  headers.set(
    "Location",
    getUpstreamAuthorizeUrl({
      upstreamUrl: "https://github.com/login/oauth/authorize",
      clientId: env.GITHUB_CLIENT_ID,
      scope: "",
      redirectUri: new URL("/callback", req.url).href,
      state,
      codeChallenge: challenge,
    }),
  );
  return new Response(null, { status: 302, headers });
}

async function callback(req: Request, env: Env) {
  const oauth = env.OAUTH_PROVIDER;
  const { request: original, data, headers } = await oauth.finishUpstream(req);
  const params = new URL(req.url).searchParams;
  if (params.get("error")) {
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  const githubToken = await exchangeCode(env, params.get("code"), UpstreamData.parse(data).verifier, new URL("/callback", req.url).href);
  const user = await githubUser(githubToken);
  console.log(`[auth] OK github:${user.login}`);

  const props: Props = { githubToken, login: user.login };
  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: String(user.id),
    metadata: { login: user.login },
    scope: original.scope,
    props,
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);


function consentPage(details: ConsentDescription, handle: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name} to earlydays-trends</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>
<h1>Connect ${name} to earlydays-trends?</h1>
<p>${origin} Access will be sent to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? "<p><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>" : ""}
<p>Next you sign in with GitHub. earlydays-trends asks for <strong>no GitHub permissions</strong>: it reads only public repository data, using your own rate limits. Your searches are not stored.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <button name="decision" value="approve">Continue with GitHub</button><button name="decision" value="deny">Cancel</button>
</form>`;
}
