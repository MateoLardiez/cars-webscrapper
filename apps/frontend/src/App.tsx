import { Routes, Route, NavLink, Link, useLocation } from "react-router-dom";
import { LoaderCircle } from "lucide-react";
import { SearchStreamProvider, useSearchStreamContext } from "./context/SearchStreamContext.js";
import SearchPage from "./pages/SearchPage.js";
import HistoryPage from "./pages/HistoryPage.js";
import HistoryDetailPage from "./pages/HistoryDetailPage.js";
import NotFoundPage from "./pages/NotFoundPage.js";
import { RouteAnnouncer } from "./components/RouteAnnouncer.js";
import ErrorBoundary from "./components/ErrorBoundary.js";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export default function App() {
  const location = useLocation();
  return (
    <SearchStreamProvider>
      <div className="flex min-h-dvh flex-col">
        <header className="border-b bg-card">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6 sm:px-8">
            <Link to="/" className="text-base font-semibold tracking-tight">
              Autos <span className="font-normal text-muted-foreground">Scraper</span>
            </Link>
            <nav className="flex gap-1">
              <SearchNavItem />
              <NavItem to="/history" label="Historial" />
            </nav>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10 sm:px-8">
          {/* key: a new page starts with a fresh boundary, so an error does not stick across pages */}
          <ErrorBoundary key={location.pathname}>
            <Routes>
              <Route path="/" element={<SearchPage />} />
              <Route path="/history" element={<HistoryPage />} />
              <Route path="/history/:id" element={<HistoryDetailPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </ErrorBoundary>
        </main>
        <RouteAnnouncer />
        <footer className="border-t py-6 text-center text-xs text-muted-foreground">
          Busca autos usados en concesionarias online
        </footer>
      </div>
    </SearchStreamProvider>
  );
}

// The "Buscar" link spins while a search runs, to show it goes on in other pages
function SearchNavItem() {
  const { status } = useSearchStreamContext();
  return <NavItem to="/" label="Buscar" busy={status === "running"} />;
}

// NavLink con la misma apariencia que un Button de shadcn: el enlace activo se resalta.
function NavItem({ to, label, busy = false }: { to: string; label: string; busy?: boolean }) {
  return (
    <NavLink
      to={to}
      end={to === "/"}
      className={({ isActive }) =>
        cn(
          buttonVariants({ variant: isActive ? "secondary" : "ghost", size: "default" }),
          !isActive && "text-muted-foreground"
        )
      }
    >
      {label}
      {busy && (
        <>
          <LoaderCircle className="animate-spin" aria-hidden="true" data-icon="inline-end" />
          <span className="sr-only">(búsqueda en curso)</span>
        </>
      )}
    </NavLink>
  );
}
