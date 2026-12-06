/**
 * API wiki — lecture seule
 *
 * Routes REST (ChatGPT / Grok HTTP direct) :
 *   GET  /api/wiki/openapi.json          → spec OpenAPI (publique)
 *   GET  /api/wiki/search                → recherche
 *   GET  /api/wiki/page/:slug            → page complète
 *   GET  /api/wiki/categories            → catégories + comptages
 *
 * Serveur MCP HTTP/SSE (Grok Connect Apps, Claude Desktop remote) :
 *   GET  /api/wiki/mcp                   → SSE stream (transport SSE)
 *   POST /api/wiki/mcp/messages          → messages MCP via SSE
 *   POST /api/wiki/mcp                   → Streamable HTTP (transport 2025)
 *
 * Auth : Bearer token via WIKI_API_KEY dans l'env.
 *   En-têtes Grok : Clef = Authorization  |  Valeur = Bearer <WIKI_API_KEY>
 *   URL Grok      : https://confidences.dhuis.com/api/wiki/mcp
 */

"use strict";

const express = require("express");
const crypto  = require("crypto");
const db      = require("../db");

const CATEGORIES = [
  { key: "position",    label: "Positions"   },
  { key: "lieux",       label: "Lieux"       },
  { key: "partenaires", label: "Partenaires" },
  { key: "jeu_de_role", label: "Scénarios"   },
  { key: "tenues",      label: "Tenues"      },
  { key: "objets",      label: "Objets"      },
  { key: "pratique",    label: "Pratiques"   },
  { key: "fantasmes",   label: "Fantasmes"   },
  { key: "biologie",    label: "Biologie"    },
];

function cleanText(md) {
  return String(md || "")
    .replace(/^#+\s+/gm, "")
    .replace(/\*\*?|__?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\n+/g, " ")
    .trim();
}

// Sessions SSE en mémoire (par instance)
const sseSessions = new Map();

// ── Outils MCP ───────────────────────────────────────────────────────────────
const MCP_TOOLS = [
  {
    name: "wiki_search",
    description: "Search the Confidence sexology wiki. Supports keyword, category, tag and maturity level filters.",
    inputSchema: {
      type: "object",
      properties: {
        q:        { type: "string",  description: "Search term — matches title and tags" },
        category: { type: "string",  description: "Category key: position, lieux, partenaires, jeu_de_role, tenues, objets, pratique, fantasmes, biologie" },
        tag:      { type: "string",  description: "Filter by exact tag (e.g. 'ultra', 'bondage')" },
        maturity: { type: "integer", description: "Minimum maturity level (0–4). 0 = all, 4 = most complete." },
        limit:    { type: "integer", description: "Max results (1–20, default 10)", default: 10 },
      },
    },
  },
  {
    name: "wiki_page",
    description: "Get the Markdown content of a wiki page. Long pages are paginated — check 'truncated' and use 'offset' to fetch the next chunk.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug:      { type: "string",  description: "Page slug or numeric id" },
        offset:    { type: "integer", description: "Character offset to start reading from (default 0)", default: 0 },
        max_chars: { type: "integer", description: "Max characters to return (default 6000, max 12000)", default: 6000 },
      },
    },
  },
  {
    name: "wiki_categories",
    description: "List all wiki categories with their article count.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "wiki_random",
    description: "Return a random wiki page, optionally filtered by category or tag.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", description: "Optional category key to restrict the random pick" },
        tag:      { type: "string", description: "Optional tag to restrict the random pick" },
      },
    },
  },
  {
    name: "wiki_related",
    description: "Return pages related to a given page (same category and/or shared tags).",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug:  { type: "string",  description: "Slug of the reference page" },
        limit: { type: "integer", description: "Max results (1–12, default 6)", default: 6 },
      },
    },
  },
  {
    name: "user_activity",
    description: "Return the wiki pages this user has rated, marked as interested, flamed or practiced. Requires WIKI_USER_ID to be configured server-side.",
    inputSchema: {
      type: "object",
      properties: {
        type:  { type: "string",  description: "Filter: 'rated', 'interested', 'flame', 'practiced', or 'all' (default)", default: "all" },
        limit: { type: "integer", description: "Max results (1–50, default 20)", default: 20 },
      },
    },
  },
];

// ── Implémentation des outils ─────────────────────────────────────────────────
function toolSearch(args) {
  const q        = String(args.q || "").toLowerCase().trim();
  const category = args.category ? String(args.category).trim() : null;
  const tag      = args.tag      ? String(args.tag).toLowerCase().trim() : null;
  const maturity = args.maturity != null ? Number(args.maturity) : null;
  const limit    = Math.min(20, Math.max(1, Number(args.limit) || 10));

  const results = db.listWikiPagesLight()
    .filter(p => {
      if (category && p.category !== category) return false;
      if (tag && !(p.tags || []).some(t => t.toLowerCase() === tag)) return false;
      if (maturity != null && (p.maturity || 0) < maturity) return false;
      if (!q) return true;
      return (p.title || "").toLowerCase().includes(q) ||
             (p.tags  || []).some(t => t.toLowerCase().includes(q));
    })
    .slice(0, limit)
    .map(p => ({ slug: p.slug || String(p.id), title: p.title, category: p.category, tags: p.tags || [], maturity: p.maturity || 0 }));

  return { content: [{ type: "text", text: JSON.stringify({ results, total: results.length }, null, 2) }] };
}

function toolPage(args) {
  const page = db.getWikiPageBySlug(args.slug) || db.getWikiPage(Number(args.slug) || 0);
  if (!page) return { isError: true, content: [{ type: "text", text: "Page not found" }] };

  const full      = page.content || "";
  const offset    = Math.max(0, Number(args.offset)    || 0);
  const maxChars  = Math.min(12000, Math.max(500, Number(args.max_chars) || 6000));
  const chunk     = full.slice(offset, offset + maxChars);
  const truncated = offset + maxChars < full.length;

  return { content: [{ type: "text", text: JSON.stringify({
    slug:        page.slug || String(page.id),
    title:       page.title,
    category:    page.category,
    tags:        page.tags || [],
    maturity:    page.maturity || 0,
    excerpt:     cleanText(full).slice(0, 300),
    content:     chunk,
    offset,
    total_chars: full.length,
    truncated,
    next_offset: truncated ? offset + maxChars : null,
  }, null, 2) }] };
}

function toolCategories() {
  const counts = {};
  db.listWikiPagesLight().forEach(p => { counts[p.category] = (counts[p.category] || 0) + 1; });
  const cats = CATEGORIES.map(c => ({ key: c.key, label: c.label, count: counts[c.key] || 0 }));
  return { content: [{ type: "text", text: JSON.stringify(cats, null, 2) }] };
}

function toolRandom(args) {
  const category = args.category ? String(args.category).trim() : null;
  const tag      = args.tag      ? String(args.tag).toLowerCase().trim() : null;

  const pool = db.listWikiPagesLight().filter(p => {
    if (category && p.category !== category) return false;
    if (tag && !(p.tags || []).some(t => t.toLowerCase() === tag)) return false;
    return true;
  });

  if (!pool.length) return { isError: true, content: [{ type: "text", text: "No pages match the given filters" }] };
  const p = pool[Math.floor(Math.random() * pool.length)];
  return { content: [{ type: "text", text: JSON.stringify({
    slug: p.slug || String(p.id), title: p.title, category: p.category, tags: p.tags || [], maturity: p.maturity || 0,
  }, null, 2) }] };
}

function toolRelated(args) {
  const limit = Math.min(12, Math.max(1, Number(args.limit) || 6));
  const ref   = db.getWikiPageBySlug(args.slug) || db.getWikiPage(Number(args.slug) || 0);
  if (!ref) return { isError: true, content: [{ type: "text", text: "Page not found" }] };

  const refTags = new Set((ref.tags || []).map(t => t.toLowerCase()));
  const refId   = ref.id;

  const scored = db.listWikiPagesLight()
    .filter(p => p.id !== refId)
    .map(p => {
      let score = 0;
      if (p.category === ref.category) score += 3;
      (p.tags || []).forEach(t => { if (refTags.has(t.toLowerCase())) score += 1; });
      return { p, score };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(x => ({ slug: x.p.slug || String(x.p.id), title: x.p.title, category: x.p.category, tags: x.p.tags || [] }));

  return { content: [{ type: "text", text: JSON.stringify({ related: scored, total: scored.length }, null, 2) }] };
}

function toolUserActivity(args, ctx) {
  const userToken = ctx && ctx.userToken;
  const user = userToken ? db.getUserByMcpToken(userToken) : null;
  if (!user) return { isError: true, content: [{ type: "text", text: "No user token — add X-User-Token header with your personal MCP key" }] };

  const type  = String(args.type || "all");
  const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));

  let where = "(cr.rating > 0 OR cr.flame = 1 OR cr.interested = 1)";
  if (type === "rated")      where = "cr.rating > 0";
  if (type === "flame")      where = "cr.flame = 1";
  if (type === "interested") where = "cr.interested = 1";
  if (type === "practiced")  where = "cr.practiced = 1";

  const rows = db.db.prepare(`
    SELECT cr.item_id, cr.rating, cr.flame, cr.interested, cr.updated_at,
           wp.title, wp.slug, wp.category, wp.tags
    FROM content_reactions cr
    JOIN wiki_pages wp ON wp.id = cr.item_id
    WHERE cr.user_id = ? AND cr.item_type = 'wiki' AND ${where}
    ORDER BY cr.updated_at DESC LIMIT ?
  `).all(user.id, limit);

  const results = rows.map(r => ({
    slug:       r.slug || String(r.item_id),
    title:      r.title,
    category:   r.category,
    tags:       (() => { try { return JSON.parse(r.tags || "[]"); } catch { return []; } })(),
    rating:     r.rating || 0,
    flame:      !!r.flame,
    interested: !!r.interested,
    updatedAt:  r.updated_at,
  }));

  return { content: [{ type: "text", text: JSON.stringify({ results, total: results.length }, null, 2) }] };
}

function handleToolCall(name, args, ctx) {
  try {
    switch (name) {
      case "wiki_search":     return toolSearch(args);
      case "wiki_page":       return toolPage(args);
      case "wiki_categories": return toolCategories();
      case "wiki_random":     return toolRandom(args);
      case "wiki_related":    return toolRelated(args);
      case "user_activity":   return toolUserActivity(args, ctx);
      default: return { isError: true, content: [{ type: "text", text: "Unknown tool: " + name }] };
    }
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: "Error: " + err.message }] };
  }
}

function handleMcpMessage(msg) {
  if (!msg || !msg.method) return null;
  const id = msg.id;

  if (msg.method === "initialize") {
    return { jsonrpc: "2.0", id, result: {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "confidence-wiki", version: "1.0.0" },
    }};
  }
  if (msg.method === "initialized") return null; // notification
  if (msg.method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (msg.method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  }
  if (msg.method === "tools/call") {
    const { name, arguments: args = {} } = msg.params || {};
    return { jsonrpc: "2.0", id, result: handleToolCall(name, args, msg._ctx || {}) };
  }
  if (id !== undefined) {
    return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
  }
  return null;
}

function getBase(req) {
  return (process.env.SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");
}

function checkAuth(req, res) {
  const key = process.env.WIKI_API_KEY;
  if (!key) return true;
  const expected = Buffer.from("Bearer " + key);
  const provided  = Buffer.from(req.headers["authorization"] || "");
  if (provided.length === expected.length && crypto.timingSafeEqual(provided, expected)) return true;
  res.status(401).json({ error: "Unauthorized" });
  return false;
}

function buildApiWikiRouter() {
  const router = express.Router();

  // ── CORS — Grok appelle depuis ses serveurs (origine distante) ────────────
  router.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin",  "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-User-Token");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  // ── Spec OpenAPI — PUBLIQUE ───────────────────────────────────────────────
  router.get("/openapi.json", (req, res) => {
    res.json(buildOpenApiSpec(getBase(req)));
  });

  // ── MCP SSE transport — GET /mcp ─────────────────────────────────────────
  router.get("/mcp", (req, res) => {
    if (!checkAuth(req, res)) return;

    res.setHeader("Content-Type",       "text/event-stream");
    res.setHeader("Cache-Control",      "no-cache");
    res.setHeader("Connection",         "keep-alive");
    res.setHeader("X-Accel-Buffering",  "no");
    res.flushHeaders();

    const sessionId = crypto.randomBytes(12).toString("hex");
    sseSessions.set(sessionId, res);

    const endpoint = `${getBase(req)}/api/wiki/mcp/messages?sessionId=${sessionId}`;
    res.write(`event: endpoint\ndata: ${endpoint}\n\n`);

    const heartbeat = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => { clearInterval(heartbeat); sseSessions.delete(sessionId); });
  });

  // ── MCP SSE transport — POST /mcp/messages ───────────────────────────────
  router.post("/mcp/messages", express.json(), (req, res) => {
    if (!checkAuth(req, res)) return;
    const sseRes = sseSessions.get(req.query.sessionId);
    if (!sseRes) return res.status(404).json({ error: "Session not found" });
    const msg = req.body;
    if (msg) msg._ctx = { userToken: req.headers["x-user-token"] || "" };
    const response = handleMcpMessage(msg);
    if (response) sseRes.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
    res.status(202).end();
  });

  // ── MCP Streamable HTTP — POST /mcp (spec 2025, sans état) ───────────────
  router.post("/mcp", express.json(), (req, res) => {
    if (!checkAuth(req, res)) return;
    const msg = req.body;
    if (msg) msg._ctx = { userToken: req.headers["x-user-token"] || "" };
    const response = handleMcpMessage(msg);
    if (response) return res.json(response);
    res.status(202).end();
  });

  // ── Auth Bearer (toutes les routes suivantes) ─────────────────────────────
  const API_KEY = process.env.WIKI_API_KEY;
  if (API_KEY) {
    const expected = Buffer.from("Bearer " + API_KEY);
    router.use((req, res, next) => {
      const provided = Buffer.from(req.headers["authorization"] || "");
      if (provided.length === expected.length &&
          crypto.timingSafeEqual(provided, expected)) return next();
      res.status(401).json({ error: "Unauthorized" });
    });
  }

  // ── Recherche ─────────────────────────────────────────────────────────────
  router.get("/search", (req, res) => {
    const q        = String(req.query.q || "").toLowerCase().trim();
    const category = req.query.category ? String(req.query.category).trim() : null;
    const limit    = Math.min(20, Math.max(1, parseInt(req.query.limit) || 10));

    const pages = db.listWikiPagesLight()
      .filter(p => {
        if (category && p.category !== category) return false;
        if (!q) return true;
        return (p.title || "").toLowerCase().includes(q) ||
               (p.tags  || []).some(t => t.toLowerCase().includes(q));
      })
      .slice(0, limit)
      .map(p => ({
        slug:     p.slug || String(p.id),
        title:    p.title,
        category: p.category,
        tags:     p.tags || [],
      }));

    res.json({ results: pages, total: pages.length });
  });

  // ── Page complète ─────────────────────────────────────────────────────────
  router.get("/page/:slug", (req, res) => {
    const page = db.getWikiPageBySlug(req.params.slug)
                 || db.getWikiPage(Number(req.params.slug) || 0);
    if (!page) return res.status(404).json({ error: "Not found" });

    res.json({
      slug:     page.slug || String(page.id),
      title:    page.title,
      category: page.category,
      tags:     page.tags || [],
      excerpt:  cleanText(page.content).slice(0, 300),
      content:  page.content || "",
    });
  });

  // ── Catégories ────────────────────────────────────────────────────────────
  router.get("/categories", (req, res) => {
    const pages = db.listWikiPagesLight();
    const counts = {};
    pages.forEach(p => { counts[p.category] = (counts[p.category] || 0) + 1; });
    res.json(CATEGORIES.map(c => ({ key: c.key, label: c.label, count: counts[c.key] || 0 })));
  });

  return router;
}

// ── Spec OpenAPI 3.1 ──────────────────────────────────────────────────────────
function buildOpenApiSpec(base) {
  const secured = [{ bearerAuth: [] }];
  return {
    openapi: "3.1.0",
    info: {
      title:       "Confidence Wiki",
      version:     "1.0.0",
      description: "Read-only API for the Confidence sexology encyclopedia. Search pages, read content, list categories.",
    },
    servers: [{ url: base }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type:         "http",
          scheme:       "bearer",
          description:  "API key — set Authorization: Bearer <WIKI_API_KEY>",
        },
      },
    },
    paths: {
      "/api/wiki/search": {
        get: {
          operationId: "searchWiki",
          summary:     "Search wiki pages by keyword and/or category",
          security:    secured,
          parameters: [
            { name: "q",        in: "query", required: false,
              schema: { type: "string" },
              description: "Search term — matches page title and tags" },
            { name: "category", in: "query", required: false,
              schema: { type: "string",
                        enum: ["position","lieux","partenaires","jeu_de_role",
                               "tenues","objets","pratique","fantasmes","biologie"] },
              description: "Filter by category key" },
            { name: "limit", in: "query", required: false,
              schema: { type: "integer", default: 10, minimum: 1, maximum: 20 },
              description: "Max number of results" },
          ],
          responses: {
            "200": {
              description: "Matching pages",
              content: { "application/json": { schema: {
                type: "object",
                properties: {
                  total:   { type: "integer" },
                  results: { type: "array", items: {
                    type: "object",
                    properties: {
                      slug:     { type: "string" },
                      title:    { type: "string" },
                      category: { type: "string" },
                      tags:     { type: "array", items: { type: "string" } },
                    },
                  }},
                },
              }}},
            },
            "401": { description: "Invalid or missing token" },
          },
        },
      },
      "/api/wiki/page/{slug}": {
        get: {
          operationId: "getWikiPage",
          summary:     "Get the full content of a wiki page",
          security:    secured,
          parameters: [{
            name: "slug", in: "path", required: true,
            schema: { type: "string" },
            description: "Page slug (from search results) or numeric id",
          }],
          responses: {
            "200": {
              description: "Page content",
              content: { "application/json": { schema: {
                type: "object",
                properties: {
                  slug:     { type: "string" },
                  title:    { type: "string" },
                  category: { type: "string" },
                  tags:     { type: "array", items: { type: "string" } },
                  excerpt:  { type: "string", description: "First 300 characters, plain text" },
                  content:  { type: "string", description: "Full content in Markdown" },
                },
              }}},
            },
            "401": { description: "Invalid or missing token" },
            "404": { description: "Page not found" },
          },
        },
      },
      "/api/wiki/categories": {
        get: {
          operationId: "listWikiCategories",
          summary:     "List all wiki categories with article counts",
          security:    secured,
          responses: {
            "200": {
              description: "Categories",
              content: { "application/json": { schema: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    key:   { type: "string" },
                    label: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              }}},
            },
            "401": { description: "Invalid or missing token" },
          },
        },
      },
    },
  };
}

module.exports = buildApiWikiRouter;
