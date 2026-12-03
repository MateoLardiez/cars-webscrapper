import { Ban, CircleAlert, CircleCheck, Clock, LoaderCircle } from "lucide-react";
import type { Search } from "@cars-webscrapper/shared";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { isCancelledSearch } from "@/lib/searchStatus";

const CONFIG = {
  running: { label: "En curso", tone: "text-primary", Icon: LoaderCircle, spin: true },
  done: { label: "Completada", tone: "text-success", Icon: CircleCheck, spin: false },
  failed: { label: "Fallida", tone: "text-destructive", Icon: CircleAlert, spin: false },
  cancelled: { label: "Cancelada", tone: "text-muted-foreground", Icon: Ban, spin: false },
  timeout: { label: "Tiempo agotado", tone: "text-destructive", Icon: Clock, spin: false },
} as const;

// Estado de una búsqueda guardada. Se reutiliza en el historial y en el detalle.
// Una cancelada se guarda como "failed": se distingue por su motivo.
export default function StatusBadge({ search }: { search: Pick<Search, "status" | "failureReason"> }) {
  const key = isCancelledSearch(search) ? "cancelled" : search.status;
  const { label, tone, Icon, spin } = CONFIG[key];
  return (
    <Badge variant="outline" className={cn("gap-1", tone)}>
      <Icon aria-hidden="true" className={cn(spin && "animate-spin")} />
      {label}
    </Badge>
  );
}
