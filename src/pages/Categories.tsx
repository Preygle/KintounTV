import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { PageHeader, PagedGrid, Status } from "../components";
import { useAsync, usePaged } from "../hooks";

export default function Categories() {
  const [params, setParams] = useSearchParams();
  const categories = useAsync(api.categories, []);
  const selected = params.get("c") || "";
  const tab = categories.data?.some((c) => c.id === selected) ? selected : categories.data?.[0]?.id ?? "";
  const paged = usePaged((page) => (tab ? api.category(tab, page) : Promise.resolve([])), [tab]);

  return (
    <>
      <PageHeader title="Browse by genre">
        <p className="page-sub">Browse anime by genre.</p>
      </PageHeader>
      {categories.data && (
        <div className="chips" role="radiogroup" aria-label="Genre">
          {categories.data.map((c) => (
            <button
              key={c.id}
              role="radio"
              aria-checked={c.id === tab}
              className={`filter-chip${c.id === tab ? " active" : ""}`}
              onClick={() => setParams({ c: c.id }, { replace: true })}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
      <PagedGrid {...paged} empty={<Status message={tab ? `No titles found for "${tab}".` : "Loading genres…"} />} />
    </>
  );
}
