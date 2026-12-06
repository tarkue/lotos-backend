// SPDX-License-Identifier: GPL-3.0-or-later
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import express from "express";
import fileUpload from "express-fileupload";
import jwt from "jsonwebtoken";
import { h5pAjaxExpressRouter } from "@lumieducation/h5p-express";
import * as H5P from "@lumieducation/h5p-server";
import svgSanitizerPackage from "@lumieducation/h5p-svg-sanitizer";

const secret = process.env.H5P_LUMI_SECRET;
if (!secret || secret.length < 32)
  throw new Error("Set H5P_LUMI_SECRET (at least 32 characters).");
const parentOrigins = process.env.H5P_LOTOS_ORIGIN.split(",").map(
  (value) => new URL(value.trim()).origin,
);
const root = resolve(process.env.H5P_DATA_DIR ?? "data");
const assets = resolve(process.env.H5P_CORE_DIR ?? "core-assets");
const configPath = join(root, "config.json");
const contentIdPattern = /^[1-9][0-9]{0,9}$/;
const sessionLifetime = 60 * 60 * 1000;
const uploadsLimit = 64 * 1024 * 1024;

await mkdir(root, { recursive: true });
await writeFile(configPath, "{}", { flag: "wx" }).catch((error) => {
  if (error.code !== "EEXIST") throw error;
});

const requestContext = new AsyncLocalStorage();
const configuration = await new H5P.H5PConfig(
  await H5P.fsImplementations.JsonStorage.create(configPath),
).load();
configuration.contentUserStateSaveInterval = false;
configuration.setFinishedEnabled = false;
configuration.enableLrsContentTypes = false;
configuration.sendUsageStatistics = false;
configuration.maxFileSize = uploadsLimit;
configuration.maxTotalSize = uploadsLimit;
const baseUrl = () => requestContext.getStore()?.base ?? "";
const scopedConfiguration = new Proxy(configuration, {
  get(target, key) {
    if (key === "baseUrl") return baseUrl();
    if (key === "contentFilesUrlPlayerOverride")
      return `${baseUrl()}/content/{{contentId}}`;
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

const libraries = new H5P.fsImplementations.FileLibraryStorage(
  join(root, "libraries"),
);
const cache = new H5P.fsImplementations.InMemoryStorage();
const libraryLocks = new H5P.SimpleLockProvider();
const temporary = new H5P.fsImplementations.DirectoryTemporaryFileStorage(
  join(root, "temporary"),
);
const urls = new H5P.UrlGenerator(scopedConfiguration);
const { ContentPermission, GeneralPermission } = H5P;
const { default: SvgSanitizer } = svgSanitizerPackage;

const permissions = {
  async checkForContent(user, permission, contentId) {
    if (!user) return false;
    if (permission === ContentPermission.Create) {
      return user.scope === "edit" && user.content === null;
    }
    if (String(contentId) !== user.content) return false;
    if (permission === ContentPermission.Edit) return user.scope === "edit";
    return (
      permission === ContentPermission.View ||
      permission === ContentPermission.Embed
    );
  },
  async checkForGeneralAction(user, permission) {
    return (
      user?.scope === "edit" &&
      permission === GeneralPermission.InstallRecommended
    );
  },
  async checkForTemporaryFile(user) {
    return user?.scope === "edit";
  },
  async checkForUserData() {
    return false;
  },
};

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": `frame-ancestors ${parentOrigins.join(" ")}`,
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  next();
});
app.use(express.json({ limit: "2mb" }));
app.get("/health", (_req, res) => res.json({ ready: true }));
app.use(express.static(resolve("dist")));

const sessions = new Map();
const usedTickets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [key, record] of sessions) {
    if (record.expires < now) sessions.delete(key);
  }
  for (const [key, expires] of usedTickets) {
    if (expires < now) usedTickets.delete(key);
  }
}, 60_000).unref();

app.post("/api/session", (req, res) => {
  const parentOrigin = req.body?.parentOrigin ?? parentOrigins[0];
  if (!parentOrigins.includes(parentOrigin)) return res.sendStatus(403);
  const ticket = req.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1];
  let claim;
  try {
    claim = jwt.verify(ticket, secret, {
      algorithms: ["HS256"],
      issuer: "lotos",
      audience: "lotos-h5p",
    });
  } catch {
    return res.sendStatus(401);
  }
  const { sub, course, scope, content, exp } = claim;
  if (
    !/^[1-9][0-9]*$/.test(sub) ||
    !Number.isSafeInteger(course) ||
    course < 1 ||
    !["edit", "play"].includes(scope) ||
    !(content === null
      ? scope === "edit"
      : typeof content === "string" && contentIdPattern.test(content)) ||
    !Number.isSafeInteger(exp) ||
    usedTickets.has(ticket)
  ) {
    return res.sendStatus(401);
  }
  usedTickets.set(ticket, exp * 1000);
  const key = randomBytes(24).toString("base64url");
  const base = `/sessions/${key}`;
  sessions.set(key, {
    base,
    course,
    scope,
    content,
    expires: Date.now() + sessionLifetime,
    id: `${course}-${sub}`,
    type: "local",
    name: "",
    email: "",
  });
  return res.json({ base, scope, contentId: content, parentOrigin });
});

const courses = new Map();
function courseRouter(course) {
  if (courses.has(course)) return courses.get(course);
  const storage = new H5P.fsImplementations.FileContentStorage(
    join(root, "courses", String(course)),
  );
  const options = { permissionSystem: permissions };
  const editor = new H5P.H5PEditor(
    cache,
    scopedConfiguration,
    libraries,
    storage,
    temporary,
    undefined,
    urls,
    {
      ...options,
      lockProvider: libraryLocks,
      fileSanitizers: [new SvgSanitizer()],
    },
  );
  editor.setRenderer((model) => model);
  const player = new H5P.H5PPlayer(
    libraries,
    storage,
    scopedConfiguration,
    undefined,
    urls,
    undefined,
    options,
  );
  player.setRenderer((model) => model);

  const router = express.Router();
  router.get("/api/edit", async (req, res) => {
    if (req.user.scope !== "edit") return res.sendStatus(403);
    const id = req.user.content;
    const model = await editor.render(id ?? undefined, "ru", req.user);
    if (!id) return res.json(model);
    const content = await editor.getContent(id, req.user);
    return res.json({
      ...model,
      library: content.library,
      metadata: content.params.metadata,
      params: content.params.params,
    });
  });
  router.get("/api/play", async (req, res) => {
    if (req.user.scope !== "play") return res.sendStatus(403);
    return res.json(
      await player.render(req.user.content, req.user, "ru", {
        readOnlyState: true,
        showDownloadButton: false,
        showEmbedButton: false,
      }),
    );
  });
  router.put("/api/content", async (req, res) => {
    if (req.user.scope !== "edit") return res.sendStatus(403);
    const { library, params } = req.body ?? {};
    if (typeof library !== "string" || !params?.params || !params?.metadata) {
      return res.sendStatus(400);
    }
    if (req.user.saving) return res.sendStatus(409);
    req.user.saving = true;
    try {
      const saved = await libraryLocks.acquire(
        `content:${course}:${req.user.content ?? "new"}`,
        () =>
          editor.saveOrUpdateContentReturnMetaData(
            req.user.content ?? undefined,
            params.params,
            params.metadata,
            library,
            req.user,
          ),
        { timeout: 20_000, maxOccupationTime: 0 },
      );
      req.user.content = String(saved.id);
      return res.json({
        contentId: req.user.content,
        metadata: saved.metadata,
      });
    } finally {
      req.user.saving = false;
    }
  });

  router.use(
    "/ajax",
    (req, res, next) => {
      if (req.user.scope !== "edit" || req.query.action === "library-upload") {
        return res.sendStatus(403);
      }
      next();
    },
    express.urlencoded({ extended: true, limit: "2mb" }),
    fileUpload({
      limits: { files: 1, fileSize: uploadsLimit },
      abortOnLimit: true,
    }),
  );
  router.use(
    h5pAjaxExpressRouter(editor, join(assets, "core"), join(assets, "editor"), {
      routeContentUserData: false,
      routeFinishedData: false,
      routeGetDownload: false,
      handleErrors: false,
    }),
  );
  courses.set(course, router);
  return router;
}

app.use("/sessions/:key", (req, res, next) => {
  const session = sessions.get(req.params.key);
  if (!session || session.expires < Date.now()) return res.sendStatus(401);
  req.user = session;
  req.language = "ru";
  req.t = (key) => key;
  return requestContext.run(session, () =>
    courseRouter(session.course)(req, res, next),
  );
});

app.use((error, _req, res, _next) => {
  const code = error.httpStatusCode ?? error.status ?? 500;
  if (res.headersSent) return res.end();
  if (code >= 500) console.error("Lumi H5P:", error.errorId ?? error.message);
  return res
    .status(code)
    .json({ error: error.errorId ?? "h5p-request-failed" });
});
app.listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? "0.0.0.0");
