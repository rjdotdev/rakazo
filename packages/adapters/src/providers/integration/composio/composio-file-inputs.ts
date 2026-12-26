import type { AdapterContext, ComputerFiles } from "@rakazo/adapter-kit";
import { computerFileInputSchema } from "../../../integrations/computer-file-input.tool-definition.js";
import { COMPOSIO_MULTI_EXECUTE_TOOL } from "./composio-batch.js";

type Schema = Record<string, unknown>;

/** The SDK surface that turns a file on the bot's computer into a tool's file input. */
export type ComposioFileClient = {
  tools?: {
    getRawComposioToolBySlug(
      slug: string,
      options?: undefined,
      requestOptions?: { signal?: AbortSignal },
    ): Promise<{ toolkit?: { slug: string }; inputParameters?: unknown }>;
  };
  files?: {
    upload(params: {
      file: File;
      toolSlug: string;
      toolkitSlug: string;
    }): Promise<{ name: string; mimetype: string; s3key: string }>;
  };
};

const FILE_INPUT = "file_uploadable";
const SCHEMA_RESULT_TOOLS = new Set(["COMPOSIO_SEARCH_TOOLS", "COMPOSIO_GET_TOOL_SCHEMAS"]);
const SCHEMA_VARIANTS = ["anyOf", "oneOf", "allOf"] as const;
const SCHEMA_CACHE_LIMIT = 500;

function isObject(value: unknown): value is Schema {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasFileInput(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.some(hasFileInput);
  if (!isObject(schema)) return false;
  if (schema[FILE_INPUT] === true) return true;
  return Object.values(schema).some(hasFileInput);
}

/** The session's own tools, which search for and run app tools, have no file inputs. */
export function isComposioSessionTool(tool: string): boolean {
  return tool.startsWith("COMPOSIO_");
}

/** Session tools whose results carry app tool schemas for the model to read. */
export function returnsToolSchemas(tool: string): boolean {
  return SCHEMA_RESULT_TOOLS.has(tool);
}

function isTextSchema(schema: unknown): boolean {
  return isObject(schema) && schema.type === "string" && !hasFileInput(schema);
}

/** Shows each file input in a tool schema as a path on the bot's computer. */
export function withComputerFileInputs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withComputerFileInputs);
  if (!isObject(value)) return value;
  if (value[FILE_INPUT] === true) return computerFileInputSchema(value.description);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withComputerFileInputs(item)]),
  );
}

/** Replaces each path given for a file input with what `replace` makes of it. */
async function withFilesReplaced(
  schema: unknown,
  value: unknown,
  replace: (path: string, field: string) => Promise<unknown>,
  field = "",
): Promise<unknown> {
  if (!isObject(schema)) return value;
  if (schema[FILE_INPUT] === true) return typeof value === "string" ? replace(value, field) : value;
  let next = value;
  for (const key of SCHEMA_VARIANTS) {
    const variants = schema[key];
    if (!Array.isArray(variants)) continue;
    // A string a plain text alternative also accepts stays text.
    if (key !== "allOf" && typeof next === "string" && variants.some(isTextSchema)) continue;
    for (const variant of variants) {
      if (hasFileInput(variant)) next = await withFilesReplaced(variant, next, replace, field);
    }
  }
  if (Array.isArray(next)) {
    const items = [];
    for (const item of next)
      items.push(await withFilesReplaced(schema.items, item, replace, field));
    return items;
  }
  if (isObject(next) && isObject(schema.properties)) {
    const properties = schema.properties;
    const fields: Schema = {};
    for (const [key, item] of Object.entries(next)) {
      const name = field ? `${field}.${key}` : key;
      fields[key] = await withFilesReplaced(properties[key], item, replace, name);
    }
    return fields;
  }
  return next;
}

/**
 * A tool's file input takes a key in the provider's own file storage. The bot passes the path of
 * a file on its computer instead. `prepare` uploads that file and passes the key it gets back;
 * `list` names the files `prepare` would upload.
 */
export function composioFileInputs(sdk: () => Promise<ComposioFileClient>) {
  const tools = new Map<
    string,
    { toolkit: string; inputParameters: Schema; takesFiles: boolean }
  >();

  async function lookUp(slug: string, signal: AbortSignal) {
    const known = tools.get(slug);
    if (known) return known;
    // A failed lookup fails the call: running it could send a path where a file belongs.
    const tool = await (await sdk()).tools?.getRawComposioToolBySlug(slug, undefined, { signal });
    if (!tool) return undefined;
    const inputParameters = isObject(tool.inputParameters) ? tool.inputParameters : {};
    const toolkit = tool.toolkit?.slug ?? "";
    const found = {
      toolkit,
      inputParameters,
      takesFiles: Boolean(toolkit) && hasFileInput(inputParameters),
    };
    if (tools.size >= SCHEMA_CACHE_LIMIT) tools.delete(tools.keys().next().value as string);
    tools.set(slug, found);
    return found;
  }

  type Replace = (
    files: NonNullable<ComposioFileClient["files"]>,
    target: { toolSlug: string; toolkitSlug: string },
    path: string,
    field: string,
  ) => Promise<unknown>;

  async function replaceInTool(slug: string, args: Schema, signal: AbortSignal, replace: Replace) {
    if (isComposioSessionTool(slug)) return args;
    const tool = await lookUp(slug, signal);
    if (!tool?.takesFiles) return args;
    const { files } = await sdk();
    if (!files) return args;
    const target = { toolSlug: slug, toolkitSlug: tool.toolkit };
    const replaced = await withFilesReplaced(tool.inputParameters, args, (path, field) =>
      replace(files, target, path, field),
    );
    return isObject(replaced) ? replaced : args;
  }

  async function replaceFiles(tool: string, args: Schema, signal: AbortSignal, replace: Replace) {
    if (tool !== COMPOSIO_MULTI_EXECUTE_TOOL || !Array.isArray(args.tools)) {
      return replaceInTool(tool, args, signal, replace);
    }
    const items = [];
    for (const item of args.tools) {
      items.push(
        isObject(item) && typeof item.tool_slug === "string" && isObject(item.arguments)
          ? {
              ...item,
              arguments: await replaceInTool(item.tool_slug, item.arguments, signal, replace),
            }
          : item,
      );
    }
    return { ...args, tools: items };
  }

  return {
    /** A tool's own input schema, for the defaults its arguments leave out. */
    async inputSchema(slug: string, signal: AbortSignal) {
      return (await lookUp(slug, signal))?.inputParameters;
    },
    async prepare(tool: string, args: Schema, context: AdapterContext): Promise<Schema> {
      const read = context.readComputerFile;
      if (!read) return args;
      return replaceFiles(tool, args, context.signal, async (files, target, path) => {
        const file = await read(path);
        return files.upload({
          file: new File([new Uint8Array(file.content)], file.name, { type: file.mimeType }),
          ...target,
        });
      });
    },
    async list(tool: string, args: Schema, signal: AbortSignal): Promise<ComputerFiles["files"]> {
      const listed: Array<{ path: string; field: string }> = [];
      await replaceFiles(tool, args, signal, async (_files, _target, path, field) => {
        listed.push({ path, field });
        // An uploaded file is an object too, so the rest of the walk goes the same way.
        return {};
      });
      return listed;
    },
  };
}
