import { Link } from "react-router-dom";
import { FileQuestion } from "lucide-react";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export default function NotFoundPage() {
  useDocumentTitle("Página no encontrada");

  return (
    <Empty className="border border-dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileQuestion />
        </EmptyMedia>
        <EmptyTitle>Página no encontrada</EmptyTitle>
        <EmptyDescription>La dirección que abriste no existe.</EmptyDescription>
      </EmptyHeader>
      <Button asChild variant="outline">
        <Link to="/">Ir a Buscar</Link>
      </Button>
    </Empty>
  );
}
