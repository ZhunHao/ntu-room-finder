import { useSearchParams } from "react-router-dom";
import { localFinderPath } from "../components/ResultCard";
import { FinderPage } from "./FinderPage";
import { VenuePage } from "./VenuePage";
export function VenueRoute() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("from");
  const from = raw !== null && localFinderPath(raw) === raw ? raw : undefined;
  const detail = <VenuePage from={from} />;
  return from ? (
    <FinderPage
      finderPath={from}
      detail={detail}
      onQueryChange={(query) => {
        const next = new URLSearchParams(params);
        next.set("from", `/${query.size ? `?${query}` : ""}`);
        setParams(next);
      }}
    />
  ) : (
    <div className="standalone-venue">{detail}</div>
  );
}
