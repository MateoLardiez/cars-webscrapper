import { Link, useParams } from "react-router-dom";
import { ArrowLeft, RotateCcw, SearchX } from "lucide-react";
import { useSearchDetail } from "../hooks/useSearchDetail.js";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import { filtersByColor } from "@/lib/colorColumn";
import { searchDetailTitle } from "@/lib/pageTitle";
import { repeatSearchState } from "@/lib/searchForm";
import { parseSearchId } from "@/lib/searchId";
import { showsFailureReason } from "@/lib/searchStatus";
import LoadError from "../components/LoadError.js";
import ResultsTable from "../components/ResultsTable.js";
import SiteStatuses from "../components/SiteStatuses.js";
import StatusBadge from "../components/StatusBadge.js";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

export default function HistoryDetailPage() {
  const { id } = useParams<{ id: string }>();
  const searchId = parseSearchId(id);
  const { state, retry } = useSearchDetail(searchId);
  useDocumentTitle(searchDetailTitle(state, searchId));

  if (state.status === "loading") {
    return (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="space-y-4">
        <BackToHistory />
        <LoadError title="No se pudo cargar la búsqueda" onRetry={retry} />
      </div>
    );
  }

  if (state.status === "missing") {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchX />
          </EmptyMedia>
          <EmptyTitle>Búsqueda no encontrada</EmptyTitle>
          <EmptyDescription>Puede que se haya eliminado o que el enlace sea incorrecto.</EmptyDescription>
        </EmptyHeader>
        <Button asChild variant="outline">
          <Link to="/history">Volver al historial</Link>
        </Button>
      </Empty>
    );
  }

  const { data } = state;
  // `carsFound` is only written when the search closes
  const running = data.status === "running";

  return (
    <div className="space-y-8">
      <BackToHistory />

      <section>
        <p className="text-xs text-muted-foreground">Búsqueda #{data.id}</p>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-4">
          <h1 className="max-w-3xl text-xl font-semibold leading-snug tracking-tight">{data.query}</h1>
          {/* Searches saved before the filters were stored cannot be repeated */}
          {data.filters && (
            <Button asChild variant="outline">
              <Link to="/" state={repeatSearchState(data.filters)}>
                <RotateCcw aria-hidden="true" data-icon="inline-start" />
                Repetir búsqueda
              </Link>
            </Button>
          )}
        </div>
        <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3">
          <Meta label="Cuándo">{new Date(data.createdAt).toLocaleString("es-AR")}</Meta>
          <Meta label="Estado">
            <StatusBadge search={data} />
          </Meta>
          <Meta label="Autos">{running ? data.cars.length : data.carsFound}</Meta>
        </dl>
      </section>

      {showsFailureReason(data) && (
        <p role="status" className="text-sm text-destructive">
          {data.status === "failed" ? "Falló" : "Sitios con error"}: {data.failureReason}
        </p>
      )}

      <SiteStatuses sites={data.sites} />

      <section>
        <h2 className="text-sm font-semibold">Resultados</h2>
        <div className="mt-3">
          <ResultsTable cars={data.cars} loading={running} colorFiltered={filtersByColor(data.filters)} />
        </div>
      </section>
    </div>
  );
}

function BackToHistory() {
  return (
    <Button asChild variant="ghost" size="sm" className="-ml-2.5">
      <Link to="/history">
        <ArrowLeft aria-hidden="true" data-icon="inline-start" />
        Volver al historial
      </Link>
    </Button>
  );
}

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm">{children}</dd>
    </div>
  );
}
