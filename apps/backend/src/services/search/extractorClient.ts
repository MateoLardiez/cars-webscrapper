import { execFile, type ExecFileException } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { CARS_CLI_SCRIPT, SCRAPLING_DIR, SCRAPLING_ENV, SCRAPLING_PYTHON } from "../../lib/scrapling.js";
import { SafeError } from "./failureReason.js";

const execFileAsync = promisify(execFile);

const ListingSchema = z.object({
  name: z.string().nullable(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  year: z.number().nullable(),
  km: z.number().nullable(),
  price_original: z.number().nullable(),
  currency_original: z.string().nullable(),
  transmission: z.string().nullable(),
  color: z.string().nullable(),
  characteristics: z.string().nullable(),
  link: z.string(),
  // Same value for the same car on different sites. Sites without one leave it out
  dedupe_key: z.string().optional(),
});

const CardSchema = z.object({
  name: z.string().nullable(),
  brand: z.string().nullable(),
  model: z.string().nullable(),
  link: z.string(),
  year: z.number().nullable(),
  km: z.number().nullable(),
  transmission: z.string().nullable(),
  price: z.number().nullable(),
  currency: z.string().nullable(),
  // Same value as the car's `dedupe_key` in its details. Sites without one leave it out
  dedupe_key: z.string().optional(),
  // The whole car, on sites whose results already give every field of the car page
  listing: ListingSchema.optional(),
});

const UnsupportedSchema = z.object({ supported: z.literal(false), error: z.string() });
const ErrorSchema = z.object({ supported: z.literal(true), error: z.string() });

const ListResultSchema = z.union([
  UnsupportedSchema,
  ErrorSchema,
  z.object({
    supported: z.literal(true),
    url_used: z.string(),
    listings: z.array(CardSchema),
    next_page_url: z.string().nullable(),
  }),
]);

const DetailsResultSchema = z.union([
  UnsupportedSchema,
  ErrorSchema,
  z.object({
    supported: z.literal(true),
    results: z.array(
      z.union([
        z.object({ url: z.string(), listing: ListingSchema }),
        // `gone`: the car does not exist any more. Without it, the page could not be read
        z.object({ url: z.string(), error: z.string(), gone: z.boolean().optional() }),
      ])
    ),
  }),
]);

const SiteInfoSchema = z.union([
  UnsupportedSchema,
  z.object({
    supported: z.literal(true),
    currency: z.string().nullable(),
    // Limits of a site that is slow to read: pages of a search, cars per details call
    max_pages: z.number().int().positive().optional(),
    details_batch: z.number().int().positive().optional(),
  }),
]);

const SiteEntrySchema = z.object({
  id: z.string(),
  start_url: z.string(),
  currency: z.string().nullable(),
});

const SiteListSchema = z.object({ sites: z.array(SiteEntrySchema) });

export type SiteEntry = z.infer<typeof SiteEntrySchema>;
export type SiteList = z.infer<typeof SiteListSchema>;
export type ListingCard = z.infer<typeof CardSchema>;
export type ListingDetails = z.infer<typeof ListingSchema>;
export type ListResult = z.infer<typeof ListResultSchema>;
export type DetailsResult = z.infer<typeof DetailsResultSchema>;
export type SiteInfo = z.infer<typeof SiteInfoSchema>;

// Filters the site can apply in its own results URL. Prices in the site's card currency.
// They only narrow the pages to read: the pipeline still checks every listing.
export interface SiteFilters {
  min_km: number | null;
  max_km: number | null;
  min_price: number | null;
  max_price: number | null;
  transmission: "manual" | "automatic" | null;
  // Canonical names from the catalog. The adapter translates them to the site's own
  brand: string | null;
  model: string | null;
}

export interface Extractor {
  /** The sites with an adapter and the URL each search starts from */
  sites(): Promise<SiteList>;
  site(url: string): Promise<SiteInfo>;
  list(url: string, filters?: SiteFilters): Promise<ListResult>;
  details(urls: string[]): Promise<DetailsResult>;
}

// Runs `python cars_cli.py <args>` and returns its stdout
export type RunCli = (args: string[]) => Promise<string>;

// The errors thrown here end up in the UI as the reason of a failure, so they never
// carry local paths or the command line. The original goes to the server log.
const LOG_CHARS = 4000;

function processFailureReason({ code, killed }: ExecFileException): string {
  if (code === "ENOENT") return "Scrapling no está instalado. Ejecutá: npm run setup:scrapling";
  // Aborts aside, `execFile` marks the process as killed when it hits the timeout
  if (killed) return "El sitio tardó demasiado en responder";
  return "Falló el lector del sitio";
}

// Aborting the signal kills the Python process in progress and rejects its call
export function carsCli(signal?: AbortSignal): RunCli {
  return async (args) => {
    try {
      const { stdout } = await execFileAsync(SCRAPLING_PYTHON, [CARS_CLI_SCRIPT, ...args], {
        cwd: SCRAPLING_DIR,
        env: { ...process.env, ...SCRAPLING_ENV },
        timeout: 180_000,
        maxBuffer: 10 * 1024 * 1024,
        signal,
      });
      return stdout;
    } catch (err) {
      // A cancellation, not a failure
      if (signal?.aborted) throw err;
      const error = err as ExecFileException & { stderr?: string };
      // The first line has the command; the rest repeats stderr. A traceback ends with the cause.
      const [summary] = error.message.split("\n");
      console.error(`cars_cli failed: ${summary}`, error.stderr?.slice(-LOG_CHARS) ?? "");
      throw new SafeError(processFailureReason(error), { cause: err });
    }
  };
}

function parseOutput<S extends z.ZodType>(schema: S, stdout: string): z.infer<S> {
  try {
    return schema.parse(JSON.parse(stdout));
  } catch (err) {
    console.error("Unexpected output from cars_cli:", String(err).slice(0, LOG_CHARS));
    throw new SafeError("Respuesta inesperada del lector del sitio", { cause: err });
  }
}

export function createExtractor(runCli: RunCli = carsCli()): Extractor {
  return {
    async sites() {
      return parseOutput(SiteListSchema, await runCli(["sites"]));
    },
    async site(url) {
      return parseOutput(SiteInfoSchema, await runCli(["site", url]));
    },
    async list(url, filters) {
      const args = filters ? ["list", url, JSON.stringify(filters)] : ["list", url];
      return parseOutput(ListResultSchema, await runCli(args));
    },
    async details(urls) {
      return parseOutput(DetailsResultSchema, await runCli(["details", ...urls]));
    },
  };
}
