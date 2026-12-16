import { memo, useState, useEffect, useRef } from "react";
import type { FeedEvent } from "@cars-webscrapper/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { isAtBottom, type Feed } from "@/lib/activityFeed";
import { cn } from "@/lib/utils";
import { describeDoneSite, describeFailureDetail, isPartialSite } from "@/lib/searchStatus";

export default function ProgressFeed({ feed }: { feed: Feed }) {
  const [showThoughts, setShowThoughts] = useState(false);
  const scrollRef = useRef<HTMLUListElement>(null);
  // Whether to follow new events: false while the user is reading older ones
  const followRef = useRef(true);

  const visible = feed.entries.filter(({ event }) =>
    showThoughts ? true : event.type !== "agent_thinking"
  );

  // Depends on the entries, not on their number: it stops growing once the feed is full
  useEffect(() => {
    const list = scrollRef.current;
    if (!list) return;
    // An emptied feed is a new search: follow it from the start
    if (feed.entries.length === 0) followRef.current = true;
    if (followRef.current) list.scrollTop = list.scrollHeight;
  }, [feed.entries, showThoughts]);

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center justify-between px-4 py-2.5">
        <span className="text-xs text-muted-foreground">Registro de la búsqueda</span>
        <div className="flex items-center gap-2">
          <Checkbox
            id="show-thoughts"
            checked={showThoughts}
            onCheckedChange={(checked) => setShowThoughts(checked === true)}
          />
          <Label htmlFor="show-thoughts" className="text-xs font-normal text-muted-foreground">
            Mostrar razonamiento
          </Label>
        </div>
      </div>
      <Separator />
      {feed.hidden > 0 && (
        <p className="px-3 pt-3 font-mono text-xs text-muted-foreground">
          {feed.hidden === 1 ? "1 evento anterior oculto" : `${feed.hidden} eventos anteriores ocultos`}
        </p>
      )}
      <ul
        ref={scrollRef}
        onScroll={(e) => {
          followRef.current = isAtBottom(e.currentTarget);
        }}
        className="max-h-[480px] space-y-2.5 overflow-y-auto p-3 font-mono text-xs leading-relaxed"
      >
        {visible.length === 0 && (
          <li className="text-muted-foreground">Sin actividad todavía.</li>
        )}
        {visible.map(({ id, event }) => (
          <FeedRow key={id} event={event} />
        ))}
      </ul>
    </div>
  );
}

// Memoized: a new event leaves the rows already in the feed as they were
const FeedRow = memo(function FeedRow({ event }: { event: FeedEvent }) {
  return (
    // No entry animation: a transform on the rows stops the browser from keeping the
    // reader's position when older rows are dropped
    <li className="flex items-start gap-2">
      <Tag type={event.type} />
      <span
        className={cn(
          "min-w-0 flex-1 break-words",
          event.type === "site_status" && isPartialSite(event) ? "text-warning" : "text-muted-foreground"
        )}
      >
        {getText(event)}
      </span>
    </li>
  );
});

const TAGS: Record<FeedEvent["type"], { text: string; tone: string }> = {
  agent_thinking: { text: "razonamiento", tone: "text-muted-foreground" },
  tool_call: { text: "herramienta", tone: "text-primary" },
  car_saved: { text: "guardado", tone: "text-success" },
  site_status: { text: "sitio", tone: "text-primary" },
  extraction_failed: { text: "error", tone: "text-destructive" },
  done: { text: "listo", tone: "text-success" },
};

function Tag({ type }: { type: FeedEvent["type"] }) {
  const { text, tone } = TAGS[type];
  return (
    <Badge variant="outline" className={cn("shrink-0 font-mono", tone)}>
      {text}
    </Badge>
  );
}

function getText(e: FeedEvent): string {
  switch (e.type) {
    case "agent_thinking":
      return e.text;
    case "tool_call":
      return `${e.name} · ${e.summary}`;
    case "car_saved":
      return e.car.name;
    case "site_status":
      if (e.status === "pending") return `${e.site} · en espera`;
      if (e.status === "running") return `${e.site} · buscando`;
      if (e.status === "done") return `${e.site} · ${describeDoneSite(e)}`;
      // The feed only mentions the saved cars next to unreadable or skipped ones
      return `${e.site} · falló: ${e.reason ?? "error desconocido"}${e.unreadable > 0 || e.missingData > 0 ? describeFailureDetail(e) : ""}`;
    case "extraction_failed":
      return e.reason;
    case "done":
      return `${e.carsFound} autos · ${(e.durationMs / 1000).toFixed(1)} s`;
  }
}
