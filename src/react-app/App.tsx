import { Navigate, Route, Routes } from "react-router-dom";
import { FinderPage } from "./pages/FinderPage";
import { AppShell } from "./components/AppShell";

export default function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<FinderPage />} />
        <Route path="/rooms" element={<h1>Room directory</h1>} />
        <Route path="/rooms/:venueId" element={<h1>Room details</h1>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
