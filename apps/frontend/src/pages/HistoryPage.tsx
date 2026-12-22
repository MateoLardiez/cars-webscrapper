import { Link } from "react-router-dom";
import { History } from "lucide-react";
import { useSearchHistory } from "../hooks/useSearchHistory.js";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import LoadError from "../components/LoadError.js";
import StatusBadge from "../components/StatusBadge.js";
import { describeHistoryCarCount } from "../lib/searchStatus.js";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export default function HistoryPage() {
  useDocumentTitle("Historial");
  const { state, loadMore, retry } = useSearchHistory();
  const searches = state.status === "loaded" ? state.searches : [];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Historial</h1>

      {state.status === "error" && <LoadError title="No se pudo cargar el historial" onRetry={retry} />}

      {state.status === "loading" && (
        <div className="space-y-3 rounded-lg border bg-card p-4" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}

      {state.status === "loaded" && searches.length === 0 && (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <History />
            </EmptyMedia>
            <EmptyTitle>Todavía no hay búsquedas</EmptyTitle>
            <EmptyDescription>Las búsquedas que ejecutes quedarán guardadas aquí.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {searches.length > 0 && (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">N.º</TableHead>
                <TableHead>Búsqueda</TableHead>
                <TableHead className="hidden sm:table-cell">Fecha</TableHead>
                <TableHead className="text-right">Autos</TableHead>
                <TableHead>Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {searches.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-mono text-xs text-muted-foreground">{s.id}</TableCell>
                  <TableCell className="w-full max-w-0">
                    <Link
                      to={`/history/${s.id}`}
                      className="block truncate font-medium underline decoration-transparent underline-offset-4 transition-colors hover:text-primary hover:decoration-current"
                    >
                      {s.query}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden text-muted-foreground sm:table-cell">
                    {new Date(s.createdAt).toLocaleString("es-AR")}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{describeHistoryCarCount(s)}</TableCell>
                  <TableCell>
                    <StatusBadge search={s} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {state.status === "loaded" && state.nextCursor !== null && (
        <div className="flex flex-col items-center gap-2">
          {state.moreFailed && (
            <p className="text-sm text-destructive">No se pudieron cargar más búsquedas.</p>
          )}
          <Button variant="outline" onClick={loadMore} disabled={state.loadingMore}>
            {state.loadingMore ? "Cargando..." : "Cargar más"}
          </Button>
        </div>
      )}
    </div>
  );
}
