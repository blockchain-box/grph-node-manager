import { useState, type ReactElement } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useParams,
} from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

function Overview() {
  const { network = "local" } = useParams();
  return <Navigate to={`/foundation/${network}/overview`} replace />;
}

export default function Console({ children }: { children: ReactElement }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route path="/foundation/:network/:section" element={children} />
          <Route path="/foundation/:network" element={<Overview />} />
          <Route
            path="*"
            element={<Navigate to="/foundation/local/overview" replace />}
          />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
