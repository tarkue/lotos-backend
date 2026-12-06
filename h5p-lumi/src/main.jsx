// SPDX-License-Identifier: GPL-3.0-or-later
import { H5PEditorUI, H5PPlayerUI } from "@lumieducation/h5p-react";
import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

const root = createRoot(document.getElementById("root"));

async function json(url, options) {
  const response = await fetch(url, options);
  if (response.status === 401)
    throw new Error("Сессия закончилась. Откройте упражнение заново.");
  if (!response.ok) throw new Error("Не удалось выполнить запрос Lumi.");
  return response.json();
}

function Editor({ session }) {
  const editor = useRef(null);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const showError = (cause) =>
    setError(cause?.message ?? "Проверьте обязательные поля упражнения.");

  async function save() {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      await editor.current.save();
    } catch (cause) {
      showError(cause);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {error && <p role="alert">{error}</p>}
      <H5PEditorUI
        ref={editor}
        contentId={session.contentId ?? "new"}
        loadContentCallback={() =>
          json(`${session.base}/api/edit`).catch((cause) => {
            showError(cause);
            throw cause;
          })
        }
        saveContentCallback={(_contentId, data) =>
          json(`${session.base}/api/content`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }).catch((cause) => {
            showError(cause);
            throw cause;
          })
        }
        onLoaded={() => setReady(true)}
        onSaveError={() =>
          setError(
            (previous) => previous || "Проверьте обязательные поля упражнения.",
          )
        }
        onSaved={(contentId, metadata) =>
          window.parent.postMessage(
            {
              type: "lotos:h5p:saved",
              contentId,
              title: metadata?.title ?? "",
            },
            session.parentOrigin,
          )
        }
      />
      <footer>
        <button type="button" onClick={save} disabled={!ready || saving}>
          {saving ? "Сохраняем…" : "Сохранить упражнение"}
        </button>
        <button
          type="button"
          onClick={() =>
            window.parent.postMessage(
              { type: "lotos:h5p:close" },
              session.parentOrigin,
            )
          }
        >
          Закрыть
        </button>
      </footer>
    </>
  );
}

function Player({ session }) {
  const [error, setError] = useState("");
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <H5PPlayerUI
        contentId={session.contentId}
        readOnlyState
        loadContentCallback={() =>
          json(`${session.base}/api/play`).catch((cause) => {
            setError(cause.message);
            throw cause;
          })
        }
      />
    </>
  );
}

async function start() {
  const frameOptions = new URLSearchParams(location.hash.slice(1));
  const ticket = frameOptions.get("ticket");
  const parentOrigin = frameOptions.get("parentOrigin");
  if (!ticket) {
    root.render(<p>Откройте упражнение из Лотоса.</p>);
    return;
  }
  history.replaceState(null, "", location.pathname);
  root.render(<p role="status">Загружаем упражнение…</p>);
  try {
    const session = await json("/api/session", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ticket}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ parentOrigin }),
    });
    const element = document.getElementById("root");
    element.dataset.scope = session.scope;
    const resize = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight;
      if (height > 0)
        window.parent.postMessage(
          { type: "lotos:h5p:height", height },
          session.parentOrigin,
        );
    });
    resize.observe(element);
    root.render(
      session.scope === "edit" ? (
        <Editor session={session} />
      ) : (
        <Player session={session} />
      ),
    );
  } catch (cause) {
    root.render(<p role="alert">{cause.message}</p>);
  }
}

start();
