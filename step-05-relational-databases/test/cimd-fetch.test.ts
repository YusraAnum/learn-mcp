// The Client ID Metadata Document fetcher (src/auth/cimd-fetch.ts) refuses
// redirects but lets 304 Not Modified through, refuses non-HTTPS URLs and
// credentials, and caps the document at 5 KB. fetch() is stubbed, so these
// tests never touch the network.
import { describe, it, expect, vi, afterEach } from "vitest";
import { workersCimdFetch, CimdFetchError, MAX_DOCUMENT_BYTES } from "../src/auth/cimd-fetch";

const URL_OK = "https://client.example/oauth/client.json";
const doc = JSON.stringify({ client_id: URL_OK, client_name: "Example", redirect_uris: ["https://client.example/cb"] });

function stubFetch(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => vi.restoreAllMocks());

describe("workersCimdFetch", () => {
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    stubFetch(new Response(null, { status, headers: { Location: "https://elsewhere.example/" } }));
    await expect(workersCimdFetch(URL_OK)).rejects.toThrow(CimdFetchError);
  });

  it("asks fetch() not to follow redirects itself", async () => {
    const spy = stubFetch(new Response(doc, { status: 200 }));
    await workersCimdFetch(URL_OK);
    expect(spy.mock.calls[0][1]?.redirect).toBe("manual");
  });

  it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
    stubFetch(new Response(null, { status: 304 }));
    const res = await workersCimdFetch(URL_OK, { headers: { "If-None-Match": '"v1"' } });
    expect(res.status).toBe(304);
  });

  it("returns a normal document unchanged", async () => {
    stubFetch(new Response(doc, { status: 200, headers: { "Content-Type": "application/json" } }));
    const res = await workersCimdFetch(URL_OK);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(doc);
  });

  it("refuses a non-HTTPS URL without fetching it", async () => {
    const spy = stubFetch(new Response(doc));
    await expect(workersCimdFetch("http://client.example/client.json")).rejects.toThrow(/non-HTTPS/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a URL with credentials in it", async () => {
    stubFetch(new Response(doc));
    await expect(workersCimdFetch("https://user:pass@client.example/client.json")).rejects.toThrow(/credentials/);
  });

  it("refuses a document that declares more than 5 KB", async () => {
    stubFetch(new Response("{}", { headers: { "Content-Length": String(MAX_DOCUMENT_BYTES + 1) } }));
    await expect(workersCimdFetch(URL_OK)).rejects.toThrow(/larger than 5 KB/);
  });

  it("refuses a document that turns out larger than 5 KB, whatever it declared", async () => {
    stubFetch(new Response("x".repeat(MAX_DOCUMENT_BYTES + 1)));
    await expect(workersCimdFetch(URL_OK)).rejects.toThrow(/larger than 5 KB/);
  });
});
