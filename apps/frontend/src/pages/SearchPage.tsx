import { useState } from "react";
import { useLocation } from "react-router-dom";
import { filtersByColor } from "@/lib/colorColumn";
import { openingForm } from "@/lib/searchForm";
import { useSearchStreamContext } from "../context/SearchStreamContext.js";
import { useCatalog } from "../hooks/useCatalog.js";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import { Button } from "@/components/ui/button";
import ResultsTable from"../components/ResultsTable.js";
import ProgressFeed from "../components/ProgressFeed.js";
import SearchForm from "../components/SearchForm.js";
import SiteStatuses from "../components/SiteStatuses.js";
import StatusBanner from "../components/StatusBanner.js";

export default function SearchPage() {
  useDocumentTitle("Buscar autos");
  const { catalog, error: catalogError, retry: retryCatalog } = useCatalog();
  const { status, filters, feed, cars, summary, failure, sites, run, cancel } = useSearchStreamContext();
  const running = status === "running";
  // "Repetir búsqueda" in the history arrives here with the saved filters
  const { state } = useLocation();
  // The form reads it only on mount. A new object on each render would defeat its memo.
  const [initialForm] = useState(() => openingForm(state, { running, filters }));

  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Nueva búsqueda</h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground">
            Definí qué auto querés. La búsqueda corre en todos los sitios disponibles, normaliza precios y
            kilometraje, y guarda las coincidencias en tiempo real.
          </p>
        </div>
        {catalogError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <p>{catalogError}. Podés buscar sin marca ni modelo.</p>
            <Button variant="outline" size="sm" onClick={retryCatalog}>
              Reintentar
            </Button>
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          Todos los filtros son opcionales. Sin completar ninguno, se buscan todos los autos, aunque una búsqueda tan amplia puede cortarse y mostrar resultados parciales.
        </p>
        <SearchForm
          catalog={catalog}
          running={running}
          initialForm={initialForm}
          onSubmit={run}
          onCancel={cancel}
        />
      </section>

      {status !== "idle" && (
        <section className="space-y-6">
          <StatusBanner status={status} summary={summary} failure={failure} />
          <SiteStatuses sites={sites} />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div>
              <h2 className="text-sm font-semibold">Resultados</h2>
              <div className="mt-3">
                <ResultsTable cars={cars} loading={running} colorFiltered={filtersByColor(filters)} />
              </div>
            </div>
            <div>
              <h2 className="text-sm font-semibold">Actividad</h2>
              <div className="mt-3">
                <ProgressFeed feed={feed} />
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
