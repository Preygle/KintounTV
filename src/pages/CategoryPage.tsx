import { Navigate, useParams } from "react-router-dom";

// Old links (/category/:id) open the category on the Categories page.
export default function CategoryPage() {
  const id = useParams().id ?? "";
  return <Navigate to={`/categories?c=${encodeURIComponent(id)}`} replace />;
}
