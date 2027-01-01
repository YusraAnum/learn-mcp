// The three pages the OAuth flow sends the user's browser to, and /invitations,
// which a person opens themselves to join a company. They are plain
// HTML with a little script, no framework. Each page is static: anything from
// the URL is shown with textContent, never as HTML, so it can't inject markup.
//
// How they continue the flow: the OAuth server redirects here with a signed
// query (it ends in &sig=...). Each page posts that query back as
// "oauth_query", and the server answers { redirect: true, url } with the
// next stop: another page, or the client's redirect_uri with the code.

// Light or dark follows the phone's or computer's own setting, like the screens.
const style = `
  :root { color-scheme: light dark; --text: #1f2328; --page: #ffffff; --line: #8c959f; --soft: #f2f2f2; --error: #b00020; }
  @media (prefers-color-scheme: dark) {
    :root { --text: #ececec; --page: #1e1e1e; --line: #8b8b8b; --soft: #333333; --error: #ff9a9a; }
  }
  body { font-family: system-ui, sans-serif; line-height: 1.45; max-width: 26rem; margin: clamp(1.5rem, 8vh, 4rem) auto; padding: 0 1rem; color: var(--text); background: var(--page); overflow-wrap: anywhere; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .8rem 0 .2rem; }
  input, button { font: inherit; min-height: 44px; padding: .5rem; width: 100%; box-sizing: border-box; color: var(--text); background: var(--page); border: 1px solid var(--line); border-radius: 8px; }
  button { margin-top: 1rem; cursor: pointer; background: var(--soft); }
  button:disabled { opacity: .6; cursor: default; }
  .row { display: flex; gap: .5rem; } .row button { flex: 1; }
  .error { color: var(--error); min-height: 1.2rem; }
  fieldset { margin: 1rem 0; border: 1px solid var(--line); border-radius: 8px; }
  fieldset label { display: flex; gap: .5rem; align-items: baseline; } fieldset input { width: auto; min-height: 0; }
  code { background: var(--soft); padding: .1rem .3rem; }
`;

// Shared helper: post JSON with the signed query, then follow the redirect.
const continueScript = `
  const oauthQuery = location.search.slice(1);
  const errorBox = document.getElementById("error");
  async function post(path, body) {
    errorBox.textContent = "";
    const res = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { errorBox.textContent = data.message || data.error_description || "Something went wrong. Try again."; return; }
    if (data.url) location.href = data.url;
    else errorBox.textContent = "Signed in. You can close this tab and return to your chat app.";
  }
`;

function page(title: string, body: string, script: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><style>${style}</style></head>
<body>${body}<p id="error" class="error" role="alert"></p>
<script>${continueScript}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Inline script only from this page; no framing (clickjacking).
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
      "Cache-Control": "no-store",
    },
  });
}

function signInPage(): Response {
  return page(
    "Sign in to Stockroom",
    `<h1>Sign in to Stockroom</h1>
     <p>Sign in, or create an account, to connect your chat app.</p>
     <form id="form">
       <label for="name">Name (new accounts only)</label><input id="name" autocomplete="name">
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password (8+ characters)</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
       <div class="row">
         <button type="submit" data-mode="sign-in">Sign in</button>
         <button type="submit" data-mode="sign-up">Create account</button>
       </div>
     </form>`,
    `
    document.getElementById("form").addEventListener("submit", (event) => {
      event.preventDefault();
      const mode = event.submitter.dataset.mode;
      const email = document.getElementById("email").value;
      const password = document.getElementById("password").value;
      const name = document.getElementById("name").value || email.split("@")[0];
      if (mode === "sign-up") post("/sign-up/email", { name, email, password });
      else post("/sign-in/email", { email, password });
    });`,
  );
}

function selectCompanyPage(): Response {
  return page(
    "Choose a company",
    `<h1>Choose a company</h1>
     <p>Your chat app will work with this company's data.</p>
     <div id="companies">Loading…</div>`,
    `
    (async () => {
      const box = document.getElementById("companies");
      const res = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
      const companies = res.ok ? await res.json() : [];
      box.textContent = companies.length ? "" : "You don't belong to any company yet.";
      for (const company of companies) {
        const button = document.createElement("button");
        button.textContent = company.name;
        button.addEventListener("click", async () => {
          const set = await fetch("/api/auth/organization/set-active", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ organizationId: company.id }),
            credentials: "same-origin",
          });
          if (!set.ok) { errorBox.textContent = "Couldn't select that company."; return; }
          post("/oauth2/continue", { postLogin: true });
        });
        box.appendChild(button);
      }
    })();`,
  );
}

function consentPage(): Response {
  return page(
    "Allow access",
    `<h1>Allow access?</h1>
     <p><strong id="client"></strong> wants to work with Stockroom data for you, in this company: <strong id="company">…</strong></p>
     <p id="name-line" hidden>It calls itself <q id="name"></q>. The app chose that name itself; we haven't checked it.</p>
     <p>After you answer, you go back to <code id="redirect"></code>. Only allow access if you recognise that address.</p>
     <fieldset id="scopes"><legend>What may it do?</legend></fieldset>
     <p>It also learns who you are: your name and email.</p>
     <div class="row">
       <button id="deny">Deny</button>
       <button id="allow">Allow</button>
     </div>`,
    `
    // Show what was checked, not what the app claims. These values come from
    // the query the server signed, so the page can trust them:
    // - a CIMD app's client_id is an HTTPS URL on a host it proved it controls;
    // - a self-registered (DCR) app has a random client_id, so show the
    //   redirect address the code will go to, which the server checked against
    //   the app's registration.
    const params = new URLSearchParams(location.search);
    const clientId = params.get("client_id") || "";
    let clientLabel = "An app that registered itself";
    try { clientLabel = "The app at " + new URL(clientId).host; } catch {}
    document.getElementById("client").textContent = clientLabel;
    let redirect = params.get("redirect_uri") || "(unknown)";
    try { const u = new URL(redirect); redirect = u.protocol + "//" + u.host; } catch {}
    document.getElementById("redirect").textContent = redirect;
    // The user can give less than the app asks for. The server refuses more.
    const meaning = {
      "stock:read": "See this company's stock, suppliers and orders",
      "stock:write": "Record stock that comes in or goes out, and prepare orders",
      "company:admin": "Manage the company: people, approvals and the audit log. Only works if you are an admin",
    };
    const asked = (params.get("scope") || "").split(" ").filter(Boolean);
    for (const scope of asked.filter((s) => meaning[s])) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = scope;
      // Reading is the least it can work with. Managing is off until the user turns it on.
      box.checked = scope !== "company:admin";
      box.disabled = scope === "stock:read";
      label.append(box, meaning[scope] + " (" + scope + ")");
      document.getElementById("scopes").append(label);
    }
    const chosen = () => {
      const off = [...document.querySelectorAll("#scopes input")].filter((box) => !box.checked).map((box) => box.value);
      return asked.filter((scope) => !off.includes(scope)).join(" ");
    };
    // The app's self-chosen name, clearly labelled as unverified.
    fetch("/api/auth/oauth2/public-client?client_id=" + encodeURIComponent(clientId), { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => { if (c && c.client_name) { document.getElementById("name").textContent = c.client_name; document.getElementById("name-line").hidden = false; } })
      .catch(() => {});
    // The company the token will be bound to. The server picks it the same way
    // (resolveCompany): the session's active one, else the user's only one.
    Promise.all(["/get-session", "/organization/list"].map((path) =>
      fetch("/api/auth" + path, { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null))))
      .then(([current, companies]) => {
        const list = companies || [];
        const active = current && current.session.activeOrganizationId;
        const company = list.find((c) => c.id === active) || (list.length === 1 ? list[0] : null);
        document.getElementById("company").textContent = company ? company.name : "(unknown: go back and choose again)";
      })
      .catch(() => {});
    document.getElementById("allow").addEventListener("click", () => post("/oauth2/consent", { accept: true, scope: chosen() }));
    document.getElementById("deny").addEventListener("click", () => post("/oauth2/consent", { accept: false }));`,
  );
}

// Not part of an OAuth flow, so its requests carry no oauth_query. Better Auth
// does the checking: it lists and accepts invitations only for a signed-in user
// whose VERIFIED email is the invited one.
function invitationsPage(): Response {
  return page(
    "Your invitations",
    `<h1>Your invitations</h1>
     <form id="form" hidden>
       <p>Sign in with the address you were invited with. New here? Create an account with it first.</p>
       <label for="name">Name (new accounts only)</label><input id="name" autocomplete="name">
       <label for="email">Email</label><input id="email" type="email" required autocomplete="email">
       <label for="password">Password (8+ characters)</label><input id="password" type="password" required minlength="8" autocomplete="current-password">
       <div class="row">
         <button type="submit" data-mode="sign-in">Sign in</button>
         <button type="submit" data-mode="sign-up">Create account</button>
       </div>
     </form>
     <div id="invitations"></div>`,
    `
    const form = document.getElementById("form");
    const box = document.getElementById("invitations");
    async function api(path, body) {
      const res = await fetch("/api/auth" + path, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: body && JSON.stringify(body),
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data && data.message) || "Something went wrong. Try again.");
      return data;
    }
    async function show() {
      errorBox.textContent = "";
      box.textContent = "";
      const current = await api("/get-session");
      form.hidden = Boolean(current);
      if (!current) return;
      if (!current.user.emailVerified) {
        box.textContent = current.user.email + " isn't verified yet, so its invitations can't be shown. Ask Stockroom to verify it, then reload this page.";
        return;
      }
      const invitations = (await api("/organization/list-user-invitations")).filter((i) => new Date(i.expiresAt) > new Date());
      if (!invitations.length) box.textContent = "No open invitations for " + current.user.email + ".";
      for (const invitation of invitations) {
        const button = document.createElement("button");
        button.textContent = "Join " + (invitation.organizationName || "the company") + " as " + invitation.role;
        button.addEventListener("click", async () => {
          button.disabled = true;
          try {
            await api("/organization/accept-invitation", { invitationId: invitation.id });
            box.textContent = "You joined. In your chat app, disconnect Stockroom, connect it again and choose this company.";
          } catch (error) { button.disabled = false; errorBox.textContent = error.message; }
        });
        box.appendChild(button);
      }
    }
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const email = document.getElementById("email").value;
      const password = document.getElementById("password").value;
      const name = document.getElementById("name").value || email.split("@")[0];
      try {
        if (event.submitter.dataset.mode === "sign-up") await api("/sign-up/email", { name, email, password });
        else await api("/sign-in/email", { email, password });
        await show();
      } catch (error) { errorBox.textContent = error.message; }
    });
    show().catch((error) => { errorBox.textContent = error.message; });`,
  );
}

/** Returns the page for this path, or null if the path isn't one of ours. */
export function renderAuthPage(request: Request): Response | null {
  if (request.method !== "GET") return null;
  switch (new URL(request.url).pathname) {
    case "/sign-in":
      return signInPage();
    case "/select-company":
      return selectCompanyPage();
    case "/consent":
      return consentPage();
    case "/invitations":
      return invitationsPage();
    default:
      return null;
  }
}
