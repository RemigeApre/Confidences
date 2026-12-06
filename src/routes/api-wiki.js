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

// Outils MCP partagés REST + MCP
const MCP_TOOLS = [
  {
    name: "wiki_search",
    description: "Search the Confidence sexology wiki by keyword and/or category. Returns matching pages (title, slug, category, tags).",
    inputSchema: {
      type: "object",
      properties: {
        q:        { type: "string",  description: "Search term — matches title and tags" },
        category: { type: "string",  description: "Category key: position, lieux, partenaires, jeu_de_role, tenues, objets, pratique, fantasmes, biologie" },
        limit:    { type: "integer", description: "Max results (1–20)", default: 10 },
      },
    },
  },
  {
    name: "wiki_page",
    description: "Get the full Markdown content of a wiki page by its slug.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Page slug or numeric id (from wiki_search results)" },
      },
    },
  },
  {
    name: "wiki_categories",
    description: "List all wiki categories with their article count.",
    inputSchema: { type: "object", properties: {} },
  },
];

function handleToolCall(name, args) {
  try {
    if (name === "wiki_search") {
      const q        = String(args.q || "").toLowerCase().trim();
      const category = args.category ? String(args.category).trim() : null;
      const limit    = Math.min(20, Math.max(1, Number(args.limit) || 10));
      const results  = db.listWikiPagesLight()
        .filter(p => {
          if (category && p.category !== category) return false;
          if (!q) return true;
          return (p.title || "").toLowerCase().includes(q) ||
                 (p.tags  || []).some(t => t.toLowerCase().includes(q));
        })
        .slice(0, limit)
        .map(p => ({ slug: p.slug || String(p.id), title: p.title, category: p.category, tags: p.tags || [] }));
      return { content: [{ type: "text", text: JSON.stringify({ results, total: results.length }, null, 2) }] };
    }

    if (name === "wiki_page") {
      const page = db.getWikiPageBySlug(args.slug) || db.getWikiPage(Number(args.slug) || 0);
      if (!page) return { isError: true, content: [{ type: "text", text: "Page not found" }] };
      return { content: [{ type: "text", text: JSON.stringify({
        slug: page.slug || String(page.id), title: page.title,
        category: page.category, tags: page.tags || [],
        excerpt: cleanText(page.content).slice(0, 300),
        content: page.content || "",
      }, null, 2) }] };
    }

    if (name === "wiki_categories") {
      const counts = {};
      db.listWikiPagesLight().forEach(p => { counts[p.category] = (counts[p.category] || 0) + 1; });
      const cats = CATEGORIES.map(c => ({ key: c.key, label: c.label, count: counts[c.key] || 0 }));
      return { content: [{ type: "text", text: JSON.stringify(cats, null, 2) }] };
    }

    return { isError: true, content: [{ type: "text", text: "Unknown tool: " + name }] };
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
    return { jsonrpc: "2.0", id, result: handleToolCall(name, args) };
  }
  if (id !== undefined) {
    return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
  }
  return null;
}

function buildApiWikiRouter() {
  const router = express.Router();

  // ── Spec OpenAPI — PUBLIQUE (Grok / ChatGPT la fetche sans token) ─────────
  router.get("/openapi.json", (req, res) => {
    const base = process.env.SITE_URL || `${req.protocol}://${req.get("host")}`;
    res.json(buildOpenApiSpec(base));
  });

  // ── MCP SSE transport (GET /mcp  +  POST /mcp/messages) ─────────────────
  // La spec 2024-11-05 : le client ouvre un stream SSE, récupère l'URL de
  // POST dans l'event "endpoint", puis envoie ses messages JSON-RPC en POST.
  router.get("/mcp", (req, res) => {
    // Auth
    const API_KEY_LOCAL = process.env.WIKI_API_KEY;
    if (API_KEY_LOCAL) {
      const expected = Buffer.from("Bearer " + API_KEY_LOCAL);
      const provided = Buffer.from(req.headers["authorization"] || "");
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
    }

    res.setHeader("Content-Type",  "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection",    "keep-alive");
    res.setHeader("X-Accel-Buffering", "no"); // nginx : désactive le buffering
    res.flushHeaders();

    const sessionId = crypto.randomBytes(12).toString("hex");
    sseSessions.set(sessionId, res);

    const base = process.env.SITE_URL || `${req.protocol}://${req.get("host")}`;
    res.write(`event: endpoint\ndata: ${base}/api/wiki/mcp/messages?sessionId=${sessionId}\n\n`);

    const heartbeat = setInterval(() => res.write(": ping\n\n"), 20000);
    req.on("close", () => { clearInterval(heartbeat); sseSessions.delete(sessionId); });
  });

  router.post("/mcp/messages", express.json(), (req, res) => {
    const API_KEY_LOCAL = process.env.WIKI_API_KEY;
    if (API_KEY_LOCAL) {
      const expected = Buffer.from("Bearer " + API_KEY_LOCAL);
      const provided = Buffer.from(req.headers["authorization"] || "");
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
    }

    const sessionId = req.query.sessionId;
    const sseRes    = sseSessions.get(sessionId);
    if (!sseRes) return res.status(404).json({ error: "Session not found" });

    const response = handleMcpMessage(req.body);
    if (response) sseRes.write(`event: message\ndata: ${JSON.stringify(response)}\n\n`);
    res.status(202).end();
  });

  // ── MCP Streamable HTTP transport (POST /mcp) — spec 2025 ─────────────────
  // Chaque message = un POST, réponse directe en JSON. Sans état.
  router.post("/mcp", express.json(), (req, res) => {
    const API_KEY_LOCAL = process.env.WIKI_API_KEY;
    if (API_KEY_LOCAL) {
      const expected = Buffer.from("Bearer " + API_KEY_LOCAL);
      const provided = Buffer.from(req.headers["authorization"] || "");
      if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
        return res.status(401).json({ error: "Unauthorized" });
      }
    }

    const response = handleMcpMessage(req.body);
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
