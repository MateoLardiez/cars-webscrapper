import { Button } from "@/components/ui/button";

interface Props {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
}

export default function PageControls({ page, pageCount, onChange }: Props) {
  const first = page === 1;
  const last = page === pageCount;

  // aria-disabled instead of disabled: the button keeps the focus on the first and last page
  return (
    <nav aria-label="Paginación de resultados" className="flex items-center gap-3">
      <Button
        variant="outline"
        className="aria-disabled:opacity-50"
        aria-disabled={first}
        onClick={() => !first && onChange(page - 1)}
      >
        Anterior
      </Button>
      <span aria-live="polite" aria-atomic="true" className="text-sm tabular-nums">
        Página {page} de {pageCount}
      </span>
      <Button
        variant="outline"
        className="aria-disabled:opacity-50"
        aria-disabled={last}
        onClick={() => !last && onChange(page + 1)}
      >
        Siguiente
      </Button>
    </nav>
  );
}
