import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandVars, formatReq, lastReq, parseReq, rememberReq, resolveUrl, sendReq } from "./req.js";

describe("parseReq", () => {
  test("GET by default, POST when there is a body", () => {
    expect(parseReq("localhost:3000/x")).toEqual({ method: "GET", url: "localhost:3000/x", headers: [], body: undefined });
    expect(parseReq('/pedidos {"item": 1, "nome": "a b"}')).toMatchObject({ method: "POST", body: '{"item": 1, "nome": "a b"}' });
  });

  test("method, headers with quotes, and a body that keeps its spaces and newlines", () => {
    const r = parseReq('put http://h/x -H "Authorization: Bearer $TOKEN" -H \'X-A: 1\' {\n  "a": 1\n}');
    expect(r).toEqual({ method: "PUT", url: "http://h/x", headers: [["Authorization", "Bearer $TOKEN"], ["X-A", "1"]], body: '{\n  "a": 1\n}' });
  });

  test("errors", () => {
    expect(parseReq("")).toContain("use:");
    expect(parseReq("POST")).toBe("falta a URL");
    expect(parseReq("/x -H semdoispontos")).toContain("cabeçalho inválido");
  });
});

test("expandVars fills known names and leaves unknown ones", () => {
  expect(expandVars("Bearer $T ${U} $NOPE", { T: "1", U: "2" })).toBe("Bearer 1 2 $NOPE");
});

describe("resolveUrl and memory per project", () => {
  const dir = mkdtempSync(join(tmpdir(), "phx-req-"));
  const file = join(dir, "req.json");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("bare localhost gets http://; other schemes are refused", () => {
    expect(String(resolveUrl("localhost:3000/a", "/p", file))).toBe("http://localhost:3000/a");
    expect(resolveUrl("file:///etc/passwd", "/p", file)).toBe("só http:// e https://");
  });

  test("a /path needs a base first, then uses the project's last one", () => {
    expect(resolveUrl("/a", "/p", file)).toContain("use a URL completa");
    rememberReq("/p", "GET http://localhost:4000/x", new URL("http://localhost:4000/x"), file);
    expect(String(resolveUrl("/a?b=1", "/p", file))).toBe("http://localhost:4000/a?b=1");
    expect(resolveUrl("/a", "/outro", file)).toContain("use a URL completa");
    expect(lastReq("/p", file)).toBe("GET http://localhost:4000/x");
  });
});

describe("sendReq + formatReq against a local server", () => {
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/echo") {
          return Response.json({ method: req.method, auth: req.headers.get("authorization"), type: req.headers.get("content-type"), body: await req.text() }, { status: 201 });
        }
        if (u.pathname === "/big") return new Response("x\n".repeat(500), { headers: { "content-type": "text/plain" } });
        return new Response("não achei", { status: 404 });
      },
    });
  });
  afterAll(() => server.stop(true));

  test("JSON body, header with a secret from the environment, pretty answer", async () => {
    process.env.PHX_TEST_TOKEN = "segredo123";
    const spec = parseReq(`POST ${server.url}echo -H "Authorization: Bearer $PHX_TEST_TOKEN" {"a":1}`) as Exclude<ReturnType<typeof parseReq>, string>;
    const url = new URL(spec.url);
    const r = await sendReq(spec, url);
    expect(r.status).toBe(201);
    const echoed = JSON.parse(r.body);
    expect(echoed).toMatchObject({ method: "POST", auth: "Bearer segredo123", type: "application/json", body: '{"a":1}' });
    const { markdown, context } = formatReq(spec, url, r);
    expect(markdown).toContain("✓ **POST /echo** → **201");
    expect(markdown).toContain("```json");
    expect(context).toContain("→ 201");
    // The secret is in the echoed answer here only because the test server echoes it back.
    expect(spec.headers[0]![1]).toBe("Bearer $PHX_TEST_TOKEN");
  });

  test("errors are marked, long answers are cut", async () => {
    const notFound = parseReq(`${server.url}nada`) as Exclude<ReturnType<typeof parseReq>, string>;
    const r = await sendReq(notFound, new URL(notFound.url));
    expect(formatReq(notFound, new URL(notFound.url), r).markdown).toContain("✗ **GET /nada** → **404");
    const big = parseReq(`${server.url}big`) as Exclude<ReturnType<typeof parseReq>, string>;
    const rb = await sendReq(big, new URL(big.url));
    expect(formatReq(big, new URL(big.url), rb).markdown).toContain("resposta cortada");
  });
});
