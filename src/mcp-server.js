#!/usr/bin/env node
/**
 * Serveur MCP (stdio) — Confidence Wiki
 * Protocole : JSON-RPC 2.0 sur Content-Length frames (comme LSP)
 * Connexion Claude Desktop : { "command": "node", "args": ["/app/src/mcp-server.js"] }
 *
 * Outils exposés (lecture seule) :
 *   wiki_search      — recherche par mot-clé et/ou catégorie
 *   wiki_page        — contenu complet d'une page (Markdown)
 *   wiki_categories  — liste des catégories avec comptages
 */

"use strict";

const path     = require("path");
const Database = require("better-sqlite3");

// ── Connexion DB (lecture seule) ─────────────────────────────────────────────
const DB_PATH = process.env.DB_PATH
  || path.join(__dirname, "..", "data", "quizz.db");

const db = new Database(DB_PATH, { readonly: true });
db.pragma("journal_mode = WAL");

// ── Helpers ──────────────────────────────────────────────────────────────────
function parse(raw, fallback) {
  try { return JSON.parse(raw || "null") ?? fallback; } catch { return fallback; }
}

function cleanMd(md) {
  return String(md || "")
    .replace(/^#+\s+/gm, "")
    .replace(/\*\*?|__?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\n+/g, " ")
    .trim();
}

// ── Outils ───────────────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: "wiki_search",
    description:
      "Search the Confidence sexology wiki by keyword and/or category. " +
      "Returns a list of matching pages (title, slug, category, tags).",
    inputSchema: {
      type: "object",
      properties: {
        q:        { type: "string",  description: "Search term — matches title and tags" },
        category: { type: "string",  description: "Filter by category key (e.g. position, pratique, objets)" },
        limit:    { type: "integer", description: "Max results (1–20, default 10)", default: 10 },
      },
    },
  },
  {
    name: "wiki_page",
    description:
      "Get the full Markdown content of a wiki page by its slug or numeric id.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", description: "Page slug or numeric id" },
      },
    },
  },
  {
    name: "wiki_categories",
    description: "List all wiki categories with their article count.",
    inputSchema: { type: "object", properties: {} },
  },
];

// ── Handlers des outils ───────────────────────────────────────────────────────
function toolSearch({ q = "", category, limit = 10 }) {
  limit = Math.min(20, Math.max(1, Number(limit) || 10));
  const lq = q.toLowerCase().trim();

  const rows = db.prepare(
    "SELECT id, slug, title, category, tags FROM wiki_pages ORDER BY title ASC"
  ).all();

  const results = rows
    .filter(r => {
      if (category && r.category !== category) return false;
      if (!lq) return true;
      if ((r.title || "").toLowerCase().includes(lq)) return true;
      const tags = parse(r.tags, []);
      return tags.some(t => t.toLowerCase().includes(lq));
    })
    .slice(0, limit)
    .map(r => ({
      slug:     r.slug || String(r.id),
      title:    r.title,
      category: r.category,
      tags:     parse(r.tags, []),
    }));

  return JSON.stringify({ results, total: results.length }, null, 2);
}

function toolPage({ slug }) {
  const row = isNaN(slug)
    ? db.prepare("SELECT * FROM wiki_pages WHERE slug = ? LIMIT 1").get(slug)
    : db.prepare("SELECT * FROM wiki_pages WHERE id = ? LIMIT 1").get(Number(slug));

  if (!row) return JSON.stringify({ error: "Page not found" });

  const excerpt = cleanMd(row.content).slice(0, 300);
  return JSON.stringify({
    slug:     row.slug || String(row.id),
    title:    row.title,
    category: row.category,
    tags:     parse(row.tags, []),
    excerpt,
    content:  row.content || "",
  }, null, 2);
}

function toolCategories() {
  const rows = db.prepare(
    "SELECT category, COUNT(*) as count FROM wiki_pages GROUP BY category"
  ).all();
  const counts = {};
  rows.forEach(r => { counts[r.category] = r.count; });

  const CATS = [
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

  return JSON.stringify(
    CATS.map(c => ({ key: c.key, label: c.label, count: counts[c.key] || 0 })),
    null, 2
  );
}

function callTool(name, args) {
  try {
    switch (name) {
      case "wiki_search":     return { content: [{ type: "text", text: toolSearch(args)     }] };
      case "wiki_page":       return { content: [{ type: "text", text: toolPage(args)       }] };
      case "wiki_categories": return { content: [{ type: "text", text: toolCategories()     }] };
      default: return { isError: true, content: [{ type: "text", text: "Unknown tool: " + name }] };
    }
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: "Error: " + err.message }] };
  }
}

// ── Transport stdio (JSON-RPC 2.0 / Content-Length) ──────────────────────────
let buf = Buffer.alloc(0);

process.stdin.on("data", chunk => {
  buf = Buffer.concat([buf, chunk]);
  processBuffer();
});

function processBuffer() {
  while (true) {
    const headerEnd = buf.indexOf("\r\n\r\n");
    if (headerEnd === -1) break;

    const header = buf.slice(0, headerEnd).toString();
    const match  = header.match(/Content-Length:\s*(\d+)/i);
    if (!match) { buf = Buffer.alloc(0); break; }

    const len       = parseInt(match[1]);
    const bodyStart = headerEnd + 4;
    if (buf.length < bodyStart + len) break;

    const body = buf.slice(bodyStart, bodyStart + len).toString("utf8");
    buf = buf.slice(bodyStart + len);

    let msg;
    try { msg = JSON.parse(body); } catch { continue; }
    handleMessage(msg);
  }
}

function send(obj) {
  const json = JSON.stringify(obj);
  const frame = `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`;
  process.stdout.write(frame);
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function handleMessage(msg) {
  if (!msg || !msg.method) return;

  switch (msg.method) {
    case "initialize":
      respond(msg.id, {
        protocolVersion: "2024-11-05",
        capabilities:    { tools: {} },
        serverInfo:      { name: "confidence-wiki", version: "1.0.0" },
      });
      break;

    case "initialized":
      // notification — pas de réponse
      break;

    case "tools/list":
      respond(msg.id, { tools: TOOLS });
      break;

    case "tools/call":
      respond(msg.id, callTool(
        (msg.params || {}).name,
        (msg.params || {}).arguments || {}
      ));
      break;

    case "ping":
      respond(msg.id, {});
      break;

    default:
      if (msg.id !== undefined) {
        send({ jsonrpc: "2.0", id: msg.id,
               error: { code: -32601, message: "Method not found" } });
      }
  }
}

process.stdin.resume();
process.stderr.write("[confidence-wiki MCP] ready\n");
