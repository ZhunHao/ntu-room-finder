import { Navigate, Route, Routes } from "react-router-dom";
import { FinderPage } from "./pages/FinderPage";
import { RoomDirectoryPage } from "./pages/RoomDirectoryPage";
import { VenueRoute } from "./pages/VenueRoute";
import { AppShell } from "./components/AppShell";

export default function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<FinderPage />} />
        <Route path="/rooms" element={<RoomDirectoryPage />} />
        <Route path="/rooms/:venueId" element={<VenueRoute />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
