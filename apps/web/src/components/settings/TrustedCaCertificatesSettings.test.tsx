// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  trustedCaCertificates: { list: vi.fn(), add: vi.fn(), remove: vi.fn() },
  scope: vi.fn(),
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: (spaceId: string) => {
    rpcMock.scope(spaceId);
    throw new Error("Space unavailable");
  },
  createSpaceRpc: (spaceId: string | null) => {
    rpcMock.scope(spaceId);
    return rpcMock;
  },
  selectedSpaceId: () => "unavailable-space",
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Spinner: () => <span />,
  SectionHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  cn: (...names: unknown[]) => names.filter(Boolean).join(" "),
  toast: { error: toastError },
}));

import { QueryUserProvider } from "../../lib/query/query";
import { TrustedCaCertificatesSettings } from "./TrustedCaCertificatesSettings";

const CERTIFICATE = {
  id: "ca1",
  name: "Example Corp Proxy CA",
  fingerprint: "B9:F0",
  expiresAt: "2126-01-01T00:00:00.000Z",
  addedAt: "2026-12-14T00:00:00.000Z",
};

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <QueryUserProvider value="user-1">
            <TrustedCaCertificatesSettings />
          </QueryUserProvider>
        </QueryClientProvider>
      </I18nProvider>,
    );
  });
  return {
    container,
    async pick(file: File) {
      const input = container.querySelector<HTMLInputElement>(
        "[data-testid='trusted-ca-certificate-file']",
      );
      if (!input) throw new Error("no file input");
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    },
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("offers to add a certificate when there are none, and adds the picked file", async () => {
  rpcMock.trustedCaCertificates.list.mockResolvedValueOnce([]).mockResolvedValue([CERTIFICATE]);
  rpcMock.trustedCaCertificates.add.mockResolvedValue(CERTIFICATE);
  const view = await render();
  await vi.waitFor(() => expect(view.container.textContent).toContain("No certificates"));
  expect(view.container.textContent).toContain("Trusted CA certificates");

  const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
  await view.pick(new File([pem], "proxy.pem"));
  await vi.waitFor(() =>
    expect(rpcMock.trustedCaCertificates.add).toHaveBeenCalledWith({ certificate: pem }),
  );
  await vi.waitFor(() => expect(view.container.textContent).toContain("Example Corp Proxy CA"));
  expect(view.container.textContent).not.toContain("No certificates");
  expect(rpcMock.scope.mock.calls.every(([spaceId]) => spaceId === null)).toBe(true);
  await view.cleanup();
});

it("sends a DER file as base64 and shows why the server refused it", async () => {
  rpcMock.trustedCaCertificates.list.mockResolvedValue([]);
  rpcMock.trustedCaCertificates.add.mockRejectedValue(
    new Error("That certificate isn't a certificate authority."),
  );
  const view = await render();
  await vi.waitFor(() => expect(view.container.textContent).toContain("No certificates"));
  await view.pick(new File([new Uint8Array([0x30, 0x82, 0x01])], "proxy.der"));
  await vi.waitFor(() =>
    expect(rpcMock.trustedCaCertificates.add).toHaveBeenCalledWith({ certificate: "MIIB" }),
  );
  await vi.waitFor(() =>
    expect(toastError).toHaveBeenCalledWith("That certificate isn't a certificate authority."),
  );
  await view.cleanup();
});

it("removes a certificate", async () => {
  rpcMock.trustedCaCertificates.list.mockResolvedValueOnce([CERTIFICATE]).mockResolvedValue([]);
  rpcMock.trustedCaCertificates.remove.mockResolvedValue({ ok: true });
  const view = await render();
  const remove = () =>
    view.container.querySelector<HTMLButtonElement>(
      "button[aria-label='Remove Example Corp Proxy CA']",
    );
  await vi.waitFor(() => expect(remove()).not.toBeNull());
  expect(view.container.textContent).toContain("Expires");
  await act(async () => remove()?.click());
  expect(rpcMock.trustedCaCertificates.remove).toHaveBeenCalledWith({ id: "ca1" });
  await vi.waitFor(() => expect(view.container.textContent).toContain("No certificates"));
  await view.cleanup();
});
