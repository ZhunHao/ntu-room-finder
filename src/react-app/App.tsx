import { Navigate, Route, Routes } from "react-router-dom";

export default function App() {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <main>
            <h1>Find a room</h1>
          </main>
        }
      />
      <Route
        path="/rooms"
        element={
          <main>
            <h1>Room directory</h1>
          </main>
        }
      />
      <Route
        path="/rooms/:venueId"
        element={
          <main>
            <h1>Room details</h1>
          </main>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
