import type {
  BrowserActRequest,
  BrowserActResult,
  BrowserNavigateRequest,
  BrowserNavigateResult,
  BrowserProvider,
  BrowserPurchaseCheckRequest,
  BrowserPurchaseCheckResult,
  BrowserPurchaseItem,
  BrowserSnapshotNode,
  BrowserSnapshotResult,
} from "@rakazo/adapter-kit";

export type CheckoutSiteOptions = {
  /** The shop's HTTPS origin, such as https://shop.paperlane.example. */
  origin: string;
  name: string;
  items: BrowserPurchaseItem[];
  total: string;
};

export type CheckoutSiteState = {
  /** What the page's shipping address holds, by field. */
  address: Partial<Record<AddressField, string>>;
  paid: boolean;
};

type AddressField = "name" | "line1" | "city" | "postalCode";

export const CHECKOUT_ADDRESS_REFS: Record<string, AddressField> = {
  e1: "name",
  e2: "line1",
  e3: "city",
  e4: "postalCode",
};
/** The card field each of the page's card boxes takes, as fill_card names it. */
export const CHECKOUT_CARD_REFS = { number: "e5", expiry: "e6", cvc: "e7" };
export const CHECKOUT_PAY_REF = "e8";

const LABELS: Record<string, string> = {
  e1: "Full name",
  e2: "Address line 1",
  e3: "City",
  e4: "Postal code",
  e5: "Card number",
  e6: "Expiry (MM/YY)",
  e7: "Security code",
};

/** A shop's one-page checkout with a full basket. Any press of its pay button counts as paid. */
export class CheckoutSite implements BrowserProvider {
  readonly state: CheckoutSiteState = { address: {}, paid: false };
  private readonly options: CheckoutSiteOptions;
  private readonly typed: Record<string, string> = {};

  constructor(options: CheckoutSiteOptions) {
    this.options = options;
  }

  describe() {
    return {
      id: "checkout-site",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { page: true, refs: true, keyless: true },
    };
  }

  async navigate(
    _computer: unknown,
    request: BrowserNavigateRequest,
  ): Promise<BrowserNavigateResult> {
    const url = URL.parse(request.url.trim());
    if (url?.origin !== this.options.origin)
      return { url: request.url, title: "", error: "This address could not be reached" };
    return this.snapshot();
  }

  async snapshot(): Promise<BrowserSnapshotResult> {
    const { origin, name, items, total } = this.options;
    const text = [...items.map((item) => `${item.name} ${item.amount}`), `Total ${total}`];
    const elements: BrowserSnapshotNode[] = [
      ...Object.entries(LABELS).map(([ref, label]) => ({
        ref,
        role: "textbox",
        name: label,
        tag: "input",
        value: this.typed[ref] ?? "",
      })),
      { ref: CHECKOUT_PAY_REF, role: "button", name: `Pay ${total}`, tag: "button" },
    ];
    const lines = [
      ...text.map((line) => `- text ${JSON.stringify(line)}`),
      ...elements.map(
        ({ role, name, ref, value }) =>
          `- ${role} ${JSON.stringify(name)} [${ref}]${
            value === undefined ? "" : ` value=${JSON.stringify(value)}`
          }`,
      ),
    ];
    return {
      url: `${origin}/checkout`,
      title: `Checkout | ${name}`,
      tree: lines.join("\n"),
      elements,
    };
  }

  async purchaseCheck(
    _computer: unknown,
    { actions = [] }: BrowserPurchaseCheckRequest,
  ): Promise<BrowserPurchaseCheckResult> {
    const steps = actions.flatMap(({ kind, ref }, index) =>
      kind === "click" && ref === CHECKOUT_PAY_REF ? [index] : [],
    );
    if (!steps.length) return { purchase: null };
    const { origin, items, total } = this.options;
    return {
      purchase: {
        steps,
        site: new URL(origin).host,
        label: `Pay ${total}`,
        amount: total,
        amountSource: "button",
        items,
      },
    };
  }

  async act(_computer: unknown, request: BrowserActRequest): Promise<BrowserActResult> {
    let completed = 0;
    for (const action of request.actions) {
      const error = this.apply(action);
      if (error)
        return { ok: false, uncertain: false, completed, error, ...(await this.snapshot()) };
      completed++;
    }
    return { ok: true, completed, ...(await this.snapshot()) };
  }

  private apply(action: BrowserActRequest["actions"][number]): string | undefined {
    const ref = "ref" in action ? action.ref : undefined;
    if (action.kind === "click" && ref === CHECKOUT_PAY_REF) {
      this.state.paid = true;
      return undefined;
    }
    if (!ref || !(ref in LABELS)) return `No field ${ref ?? ""} on this page`;
    if (action.kind === "click") return undefined;
    if (action.kind !== "fill" && action.kind !== "type")
      return `Unsupported action ${action.kind}`;
    this.typed[ref] = action.text;
    const field = CHECKOUT_ADDRESS_REFS[ref];
    if (field) this.state.address[field] = action.text;
    return undefined;
  }
}
