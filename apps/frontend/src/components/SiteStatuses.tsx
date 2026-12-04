import { Ban, CircleAlert, CircleCheck, CircleDashed, LoaderCircle } from "lucide-react";
import type { SiteStatus } from "@cars-webscrapper/shared";
import { cn } from "@/lib/utils";
import { isCancelledSite } from "@/lib/searchStatus";

// One row per site: whether it is still running, how many cars it gave, why it failed
export default function SiteStatuses({ sites }: { sites: SiteStatus[] }) {
  if (sites.length === 0) return null;
  return (
    <ul className="divide-y rounded-lg border bg-card text-sm" aria-label="Estado por sitio">
      {sites.map((site) => (
        <li key={site.site} className="flex items-start gap-3 px-4 py-2.5">
          <StatusIcon site={site} />
          <span className="font-medium capitalize">{site.site}</span>
          <span className={cn("min-w-0 flex-1 break-words", site.status === "failed" && !isCancelledSite(site) ? "text-destructive" : "text-muted-foreground")}>
            {describe(site)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function describe(site: SiteStatus): string {
  if (site.status === "pending") return "En espera";
  if (site.status === "running") return "Buscando…";
  if (isCancelledSite(site)) return "Cancelada";
  if (site.status === "failed") {
    const saved = site.carsFound > 0 ? ` (${site.carsFound} autos guardados antes del error)` : "";
    return `Falló: ${site.reason ?? "error desconocido"}${saved}`;
  }
  return `${site.carsFound} autos`;
}

function StatusIcon({ site }: { site: SiteStatus }) {
  const common = "mt-0.5 size-4 shrink-0";
  if (site.status === "pending") return <CircleDashed aria-hidden="true" className={cn(common, "text-muted-foreground")} />;
  if (site.status === "running") return <LoaderCircle aria-hidden="true" className={cn(common, "animate-spin text-primary")} />;
  if (isCancelledSite(site)) return <Ban aria-hidden="true" className={cn(common, "text-muted-foreground")} />;
  if (site.status === "failed") return <CircleAlert aria-hidden="true" className={cn(common, "text-destructive")} />;
  return <CircleCheck aria-hidden="true" className={cn(common, "text-success")} />;
}
