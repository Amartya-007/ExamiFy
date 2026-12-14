import assert from "node:assert/strict";
import test from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ErrorPage from "../app/error";
import GlobalError from "../app/global-error";
import NotFound from "../app/not-found";

const secret = "private-fixture";
const props = {
  error: Object.assign(new Error(secret), { digest: secret }),
  reset() {},
  retry() {},
};

test("root layout failures provide an independent document and recovery controls", () => {
  const html = renderToStaticMarkup(createElement(GlobalError, props));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<body><main/);
  assert.match(html, /Try again/);
  assert.match(html, /href="\/"/);
  assert.doesNotMatch(html, /private-fixture/);
});

test("render failures offer recovery without rendering arbitrary exception properties", () => {
  const html = renderToStaticMarkup(createElement(ErrorPage, props));
  assert.doesNotMatch(html, /private-fixture/);
  assert.match(html, /role="alert"/);
  assert.match(html, /<button[^>]*>.*Try again/);
  assert.match(html, /href="\/"/);
});

test("unsupported verified MFA factors offer recovery without promising a TOTP challenge", async () => {
  const { default: Authenticator } = await import("../app/auth/mfa/authenticator");
  const html = renderToStaticMarkup(
    createElement(Authenticator, {
      factorIds: [],
      enrolled: true,
      challenge: true,
      mandatory: false,
      destination: "/dashboard",
    }),
  );
  assert.match(html, /unsupported|isn.t supported|cannot verify/i);
  assert.match(html, /href="\/contact"/);
  assert.doesNotMatch(html, /href="\/dashboard"/);
});

test("missing and inaccessible pages share non-disclosing guidance and a home link", () => {
  // tsx uses the classic JSX runtime for components outside the tsconfig include globs.
  Object.assign(globalThis, { React });
  let html: string;
  try {
    html = renderToStaticMarkup(createElement(NotFound));
  } finally {
    Reflect.deleteProperty(globalThis, "React");
  }
  assert.match(html, /<main/);
  assert.match(html, /404/);
  assert.match(html, /access|permission/);
  assert.match(html, /href="\/"/);
});
