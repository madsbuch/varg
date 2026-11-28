/**
 * Battle track player card for a workout. Tracks are composed in the
 * background (see ensureAllTracks); this card plays what's cached and
 * reports the composer's real state — including failures, loudly.
 * All Suno configuration lives on the Settings page.
 */
import { openSettings } from "../lib/nav";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MusicProfile } from "../types";
import {
  deleteCachedTrack,
  ensureAllTracks,
  generateTrack,
  getCachedTrack,
  loadMusicSettings,
  onEnsureStatus,
  putCachedTrack,
  type CachedTrack,
  type EnsureStatus,
} from "../lib/music";
import { ConfirmSheet } from "./ui";
import { ensureSongLoops } from "../lib/song-loops";
import { SongBeats } from "./SongBeats";

export function BattleTrack({
  cacheKey,
  workoutName,
  profile,
  label = "Battle track",
  songId,
}: {
  cacheKey: string;
  workoutName: string;
  profile: MusicProfile;
  /** Card title: an adaptive ride's songs say which one they are. */
  label?: string;
  /** A song from the collection: show its beat metadata under the player. */
  songId?: string | undefined;
}) {
  const [track, setTrack] = useState<CachedTrack | null | undefined>(undefined);
  const [ensure, setEnsure] = useState<EnsureStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmRegen, setConfirmRegen] = useState(false);
  const hasKey = loadMusicSettings().apiKey !== "";
  const audio = useRef<HTMLAudioElement>(null);

  useEffect(() => onEnsureStatus(setEnsure), []);

  // Load from cache; while the track is still being composed in the
  // background, re-check every 10 s so it appears without a reload.
  const trackMissing = track == null;
  useEffect(() => {
    let alive = true;
    const check = () => {
      void getCachedTrack(cacheKey)
        .then((t) => {
          if (alive) setTrack(t ?? null);
        })
        .catch(() => {
          if (alive) setTrack(null);
        });
    };
    check();
    const id = trackMissing ? setInterval(check, 10_000) : undefined;
    return () => {
      alive = false;
      if (id !== undefined) clearInterval(id);
    };
  }, [cacheKey, trackMissing]);

  const url = useMemo(
    () => (track ? URL.createObjectURL(track.blob) : undefined),
    [track],
  );
  useEffect(() => {
    const player = audio.current;
    return () => {
      player?.pause();
      if (url) URL.revokeObjectURL(url);
    };
  }, [url]);

  const regenerate = async () => {
    const settings = loadMusicSettings();
    if (!settings.apiKey) return;
    setBusy(true);
    setError("");
    // The delete has to happen first — with the old track still cached, the
    // background composer prunes the new pending task and generateTrack
    // hands back the *old* track as a success: a credit burned in silence.
    // So the paid track is stashed and put back if the new one never lands.
    const previous = track;
    try {
      await deleteCachedTrack(cacheKey);
      setTrack(null);
      setTrack(
        await generateTrack(cacheKey, workoutName, profile, settings, () => undefined),
      );
      // A song: the beat model finds its new loop now, not mid-ride.
      void ensureSongLoops();
    } catch (e) {
      if (previous) {
        await putCachedTrack(previous);
        setTrack(previous);
      }
      setError(e instanceof Error ? e.message : "Track generation failed.");
    } finally {
      setBusy(false);
    }
  };

  // What to show while there's no track — the composer's REAL state.
  const missingBody = (() => {
    if (!hasKey) {
      return (
        <button className="link" style={{ fontSize: 13, marginTop: 10 }} onClick={() => { openSettings("music"); }}>
          No music yet · add your kie.ai key in Skipan → Music
        </button>
      );
    }
    if (ensure?.running) {
      return (
        <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          Composing tracks on Suno's servers
          {ensure.current ? `, requesting: ${ensure.current}` : ""}… Locking
          your phone is fine; the player appears here as soon as it's ready.
        </div>
      );
    }
    if (ensure?.error) {
      return (
        <>
          <div
            style={{
              color: "var(--danger)",
              fontSize: 13,
              fontWeight: 700,
              marginTop: 10,
            }}
          >
            Composing failed: {ensure.error}
          </div>
          <button
            className="btn sm"
            style={{ marginTop: 8 }}
            onClick={() => {
              void ensureAllTracks();
            }}
          >
            Retry
          </button>
        </>
      );
    }
    if (ensure?.pending) {
      return (
        <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>
          {ensure.pending} track{ensure.pending === 1 ? " is" : "s are"} still
          composing on Suno's servers; they're picked up automatically while
          the app is open.
        </div>
      );
    }
    return (
      <button
        className="btn sm"
        style={{ marginTop: 10 }}
        onClick={() => {
          void ensureAllTracks();
        }}
      >
        Compose track
      </button>
    );
  })();

  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="row">
        <div>
          <h3 style={{ fontSize: 15 }}>{label}</h3>
          <div className="faint" style={{ fontSize: 12 }}>
            {profile.style} · {profile.bpm} BPM
          </div>
        </div>
      </div>

      {track && url ? (
        <>
          <audio ref={audio} controls preload="metadata" aria-label={`${workoutName} battle track`} src={url} style={{ width: "100%", marginTop: 10 }} />
          {songId && <SongBeats songId={songId} createdAt={track.createdAt} />}
          {busy ? (
            <div className="muted" style={{ fontSize: 13, marginTop: 6 }}>
              Composing a new track on Suno's servers. Locking your phone is
              fine…
            </div>
          ) : (
            <button
              className="link faint"
              style={{ fontSize: 12, marginTop: 6 }}
              onClick={() => {
                setConfirmRegen(true);
              }}
            >
              generate a new track
            </button>
          )}
        </>
      ) : track === null ? (
        busy ? (
          <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>
            Composing a new track…
          </div>
        ) : (
          missingBody
        )
      ) : null}

      {error && (
        <div
          style={{
            color: "var(--danger)",
            fontSize: 13,
            fontWeight: 700,
            marginTop: 8,
          }}
        >
          {error}
        </div>
      )}

      {confirmRegen && (
        <ConfirmSheet
          title="Generate a new track"
          message={`Compose a new battle track for "${workoutName}"? That costs one Suno generation and replaces the current track. The current one is kept if the new one fails.`}
          confirmLabel="Generate"
          danger={false}
          onConfirm={() => {
            void regenerate();
          }}
          onClose={() => {
            setConfirmRegen(false);
          }}
        />
      )}
    </div>
  );
}
