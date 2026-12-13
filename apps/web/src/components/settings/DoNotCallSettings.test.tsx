// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  phoneCalls: {
    doNotCallList: vi.fn(),
    doNotCallAdd: vi.fn(),
    doNotCallRemove: vi.fn(),
  },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...props} />,
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FieldGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FieldLabel: ({ children, htmlFor }: { children?: ReactNode; htmlFor?: string }) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
  FormActions: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  SectionHeading: ({ children }: { children?: ReactNode }) => <h3>{children}</h3>,
  toast: { error: toastError },
}));

import { QueryUserProvider } from "../../lib/query/query";
import { DoNotCallSettings } from "./DoNotCallSettings";

let mounted: { root: Root; container: HTMLElement } | null = null;

afterEach(async () => {
  if (mounted) {
    const { root, container } = mounted;
    mounted = null;
    await act(async () => root.unmount());
    container.remove();
  }
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted = { root, container };
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-1">
          <DoNotCallSettings />
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
  return container;
}

async function setInput(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("lists Do Not Call entries, adds a number, and removes one", async () => {
  const optOut = {
    id: "dnc-1",
    number: "+14155550100",
    label: "Corner Bistro",
    source: "callee_opt_out" as const,
    reason: "Stop calling me",
    callId: "call-1",
    createdAt: "2026-12-13T12:00:00.000Z",
  };
  const added = {
    id: "dnc-2",
    number: "+18005550199",
    label: "Acme",
    source: "manual" as const,
    reason: null,
    callId: null,
    createdAt: "2026-12-13T12:05:00.000Z",
  };
  rpcMock.phoneCalls.doNotCallList
    .mockResolvedValueOnce([optOut])
    .mockResolvedValueOnce([added, optOut])
    .mockResolvedValue([optOut]);
  rpcMock.phoneCalls.doNotCallAdd.mockResolvedValue(added);
  rpcMock.phoneCalls.doNotCallRemove.mockResolvedValue({ removed: true });

  const container = await render();
  await vi.waitFor(() => expect(container.textContent).toContain("(415) 555-0100"));
  expect(container.textContent).toContain("Corner Bistro");
  expect(container.textContent).toContain("Asked not to be called");

  const addButton = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Add number",
  );
  await act(async () => addButton?.click());

  const inputs = [...container.querySelectorAll("input")];
  await setInput(inputs[0]!, "(800) 555-0199");
  await setInput(inputs[1]!, "Acme");

  const submit = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add");
  await act(async () => submit?.click());
  expect(rpcMock.phoneCalls.doNotCallAdd).toHaveBeenCalledWith({
    number: "(800) 555-0199",
    label: "Acme",
  });
  await vi.waitFor(() => expect(container.textContent).toContain("(800) 555-0199"));

  const remove = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove (800) 555-0199"]',
  );
  await act(async () => remove?.click());
  expect(rpcMock.phoneCalls.doNotCallRemove).toHaveBeenCalledWith({ number: "+18005550199" });
  await vi.waitFor(() => expect(container.textContent).not.toContain("(800) 555-0199"));
});

it("shows validation errors when adding an invalid number", async () => {
  rpcMock.phoneCalls.doNotCallList.mockResolvedValue([]);
  rpcMock.phoneCalls.doNotCallAdd.mockRejectedValue(
    new Error("Emergency and N11 service numbers cannot be called."),
  );

  const container = await render();
  await vi.waitFor(() => expect(rpcMock.phoneCalls.doNotCallList).toHaveBeenCalled());
  const addButton = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === "Add number",
  );
  await act(async () => addButton?.click());
  await setInput(container.querySelector("input")!, "911");
  const submit = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add");
  await act(async () => submit?.click());

  await vi.waitFor(() =>
    expect(container.textContent).toContain("Emergency and N11 service numbers cannot be called."),
  );
});
