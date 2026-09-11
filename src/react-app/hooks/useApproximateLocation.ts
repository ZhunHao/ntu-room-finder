import { useCallback, useRef, useState } from "react";

export type ApproximateLocationState =
  "idle" | "requesting" | "ready" | "denied" | "unavailable";

export function useApproximateLocation(): {
  state: ApproximateLocationState;
  coordinates?: [number, number];
  request: () => void;
} {
  const [state, setState] = useState<ApproximateLocationState>("idle");
  const [coordinates, setCoordinates] = useState<[number, number]>();
  const requestId = useRef(0);

  const request = useCallback(() => {
    const id = ++requestId.current;
    setCoordinates(undefined);
    if (!navigator.geolocation) {
      setState("unavailable");
      return;
    }
    setState("requesting");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (requestId.current !== id) return;
        setCoordinates([position.coords.latitude, position.coords.longitude]);
        setState("ready");
      },
      (error) => {
        if (requestId.current !== id) return;
        setCoordinates(undefined);
        setState(error.code === 1 ? "denied" : "unavailable");
      },
      { enableHighAccuracy: false, timeout: 10000 },
    );
  }, []);

  return { state, coordinates, request };
}
