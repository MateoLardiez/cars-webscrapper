import { memo, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, CarFront, ChevronsUpDown } from "lucide-react";
import { siteName, type Car } from "@cars-webscrapper/shared";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { nextSort, sortCars, type Sort, type SortKey } from "@/lib/carSort";
import { colorText, showsColorColumn } from "@/lib/colorColumn";
import { describeRange, paginate } from "@/lib/pagination";
import PageControls from "./PageControls.js";

const money = (n: number) => n.toLocaleString("es-AR", { maximumFractionDigits: 0 });

// Solo los dos valores canónicos del backend tienen etiqueta; el resto (texto crudo
// de búsquedas viejas) se muestra como vacío.
function transmissionLabel(value: string | null): string {
  if (value === "manual") return "Manual";
  if (value === "automatic") return "Automática";
  return "—";
}

interface Props {
  cars: Car[];
  /** true mientras la búsqueda sigue en curso y todavía no llegó ningún auto */
  loading?: boolean;
  /** The search filtered by color: cars without one are marked as unverified */
  colorFiltered: boolean;
}

// Memoized: most events of a running search do not touch the cars
export default memo(function ResultsTable({ cars, loading = false, colorFiltered }: Props) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [requestedPage, setRequestedPage] = useState(1);
  const sorted = useMemo(() => sortCars(cars, sort), [cars, sort]);
  const showColor = useMemo(() => showsColorColumn(cars, colorFiltered), [cars, colorFiltered]);
  const page = paginate(sorted, requestedPage);
  // A new search empties the cars: without this the old page would come back as they arrive
  if (page.page !== requestedPage) setRequestedPage(page.page);

  if (cars.length === 0 && loading) return <ResultsSkeleton />;

  if (cars.length === 0) {
    return (
      <Empty className="border border-dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CarFront />
          </EmptyMedia>
          <EmptyTitle>Sin resultados</EmptyTitle>
          <EmptyDescription>Esta búsqueda no guardó ningún auto.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  function toggleSort(key: SortKey) {
    setSort((prev) => nextSort(prev, key));
    setRequestedPage(1);
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-card">
        <Table className="min-w-[640px]">
          <TableHeader>
            <TableRow>
              <TableHead>Auto</TableHead>
              <SortHead label="Precio" sortKey="priceUsd" sort={sort} onSort={toggleSort} />
              <SortHead label="Año" sortKey="year" sort={sort} onSort={toggleSort} />
              <SortHead label="Km" sortKey="km" sort={sort} onSort={toggleSort} />
              <TableHead>Transmisión</TableHead>
              <TableHead>Sitio</TableHead>
              {showColor && <TableHead>Color</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.items.map((car) => (
              <CarRow key={car.id} car={car} showColor={showColor} colorFiltered={colorFiltered} />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{describeRange(page)}</p>
        {page.pageCount > 1 && (
          <PageControls page={page.page} pageCount={page.pageCount} onChange={setRequestedPage} />
        )}
      </div>
    </div>
  );
});

function SortHead({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  sort: Sort | null;
  onSort: (key: SortKey) => void;
}) {
  const active = sort?.key === sortKey ? sort.dir : null;
  const ariaSort = active === "asc" ? "ascending" : active === "desc" ? "descending" : "none";
  const Icon = active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ChevronsUpDown;
  return (
    <TableHead aria-sort={ariaSort} className="text-right">
      <Button variant="ghost" size="sm" className="-mr-2" onClick={() => onSort(sortKey)}>
        {label}
        <Icon aria-hidden="true" data-icon="inline-end" className={active ? "text-primary" : ""} />
      </Button>
    </TableHead>
  );
}

// Memoized so a new car does not repaint the rows already on screen
const CarRow = memo(function CarRow({
  car,
  showColor,
  colorFiltered,
}: {
  car: Car;
  showColor: boolean;
  colorFiltered: boolean;
}) {
  const foreign =
    car.priceOriginal != null && car.currencyOriginal && car.currencyOriginal !== "USD";

  return (
    <TableRow>
      <TableCell className="max-w-[260px]">
        <a
          href={car.link}
          target="_blank"
          rel="noreferrer"
          className="block truncate font-medium underline decoration-transparent underline-offset-4 transition-colors hover:text-primary hover:decoration-current"
        >
          {car.name}
        </a>
        {car.model && (
          <span className="block truncate text-xs text-muted-foreground">{car.model}</span>
        )}
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">
        {car.priceUsd != null ? (
          <span className="font-medium text-primary">${money(car.priceUsd)}</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
        {foreign && (
          <span className="block text-xs text-muted-foreground">
            {money(car.priceOriginal!)} {car.currencyOriginal}
          </span>
        )}
      </TableCell>
      <NumCell value={car.year?.toString()} />
      <NumCell value={car.km?.toLocaleString("es-AR")} />
      <TableCell className="text-muted-foreground">{transmissionLabel(car.transmission)}</TableCell>
      <TableCell className="text-muted-foreground">{car.site ? siteName(car.site) : "—"}</TableCell>
      {showColor && <TableCell className="text-muted-foreground">{colorText(car.color, colorFiltered)}</TableCell>}
    </TableRow>
  );
});

function NumCell({ value }: { value: string | undefined }) {
  return (
    <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
      {value ?? "—"}
    </TableCell>
  );
}

function ResultsSkeleton() {
  return (
    <div className="rounded-lg border bg-card p-4" aria-busy="true" aria-label="Cargando resultados">
      <div className="space-y-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center justify-between gap-6">
            <div className="space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
