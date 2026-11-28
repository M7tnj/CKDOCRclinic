/**
 * Client-side sign-in gate for the GitHub Pages build.
 *
 * GitHub Pages serves static files only — there is no server to authenticate
 * against — so this is a lightweight, demonstrator-level access screen: a
 * fixed demo account, remembered in sessionStorage (or localStorage when
 * "Keep me signed in" is checked). It keeps the portal out of casual view
 * and gives the header a real Sign out action; it is NOT a security
 * boundary (everything is open source and served statically).
 */

import { icon } from "./ui.js";

const SESSION_KEY = "ckd-portal-session-v1";

/* Single demo account for the research demonstrator. */
const DEMO_USER = "nephro";
const DEMO_PASS = "chronos-ckd";

function storage(remember) {
  return remember ? window.localStorage : window.sessionStorage;
}

export function isAuthed() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY) || window.localStorage.getItem(SESSION_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    return Boolean(s && s.user && s.at);
  } catch {
    return false;
  }
}

export function sessionUser() {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY) || window.localStorage.getItem(SESSION_KEY);
    const s = raw ? JSON.parse(raw) : null;
    return s?.user || null;
  } catch {
    return null;
  }
}

export function signOut() {
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
    window.localStorage.removeItem(SESSION_KEY);
  } catch { /* private mode */ }
}

export function renderLogin(root, onSuccess) {
  root.innerHTML = "";

  const card = document.createElement("div");
  card.className = "login-wrap";
  card.innerHTML = `
    <form class="card login-card" novalidate>
      <span class="login-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
      </span>
      <h1 class="login-title">CKD Survival Portal</h1>
      <p class="login-sub">CHRONOS-CKD · 500-patient cohort · sign in to continue</p>

      <label class="login-field">
        <span class="login-label">Username</span>
        <input class="input" name="username" autocomplete="username" spellcheck="false" placeholder="e.g. nephro" required />
      </label>
      <label class="login-field">
        <span class="login-label">Password</span>
        <input class="input" name="password" type="password" autocomplete="current-password" placeholder="••••••••••" required />
      </label>

      <label class="login-remember">
        <input type="checkbox" name="remember" />
        <span>Keep me signed in on this device</span>
      </label>

      <p class="login-error" data-error hidden></p>

      <button class="btn btn-primary btn-block" type="submit">${icon("lock")} Sign in</button>

      <div class="login-hint">
        <p class="strong xsmall" style="margin:0 0 0.25rem;">Demonstrator account</p>
        <p class="xsmall" style="margin:0;">username <code>${DEMO_USER}</code> · password <code>${DEMO_PASS}</code></p>
        <p class="xsmall muted" style="margin:0.4rem 0 0;">Client-side gate for the static GitHub Pages build — illustrative only, not a security boundary.</p>
      </div>
    </form>`;

  const form = card.querySelector("form");
  const errBox = card.querySelector("[data-error]");

  function fail(msg) {
    errBox.textContent = msg;
    errBox.hidden = false;
    form.querySelector('input[name="password"]').value = "";
    form.querySelector('input[name="password"]').focus();
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    errBox.hidden = true;
    const user = form.username.value.trim();
    const pass = form.password.value;
    if (!user || !pass) { fail("Enter both a username and a password."); return; }
    if (user.toLowerCase() !== DEMO_USER || pass !== DEMO_PASS) {
      fail("Unknown username or wrong password — use the demonstrator account shown below.");
      return;
    }
    try {
      storage(form.remember.checked).setItem(
        SESSION_KEY,
        JSON.stringify({ user, at: new Date().toISOString() }),
      );
    } catch { /* storage unavailable — proceed without persistence */ }
    onSuccess();
  });

  root.appendChild(card);
  form.username.focus();
}
