import React, { useSyncExternalStore } from "react";
import "../../styles/admin/build-refresh.css";
import { buildRefreshView, refreshNow, subscribeBuildRefresh } from "../../utils/build-refresh";

/** 1.2.21: thin bar at the top when a newer page is live. It never covers the header's buttons. */
export function BuildRefreshBar({ theme }: { theme: string }) {
  const view = useSyncExternalStore(subscribeBuildRefresh, buildRefreshView);
  if (view.phase === "idle") return null;
  return (
    <div className={"hb build-refresh" + (theme === "dark" ? " theme-dark" : "")} role="status" aria-live="polite" aria-label="新版本">
      {view.phase === "countdown" ? (
        <span>有新版本，{view.seconds} 秒后刷新</span>
      ) : (
        <>
          <span>有新版本，点一下刷新</span>
          <button className="build-refresh-go" type="button" onClick={refreshNow}>刷新</button>
        </>
      )}
    </div>
  );
}
