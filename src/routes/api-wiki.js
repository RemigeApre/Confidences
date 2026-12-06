/**
 * API REST wiki — lecture seule
 *
 * Routes :
 *   GET /api/wiki/openapi.json  → spec (publique, pour import Grok / ChatGPT)
 *   GET /api/wiki/search        → recherche par mot-clé / catégorie
 *   GET /api/wiki/page/:slug    → contenu complet d'une page
 *   GET /api/wiki/categories    → liste des catégories + comptages
 *
 * Auth : Bearer token via WIKI_API_KEY dans l'env.
 *   Header attendu :  Authorization: Bearer <WIKI_API_KEY>
 *   Grok Connect Apps — Clef : Authorization   Valeur : Bearer <WIKI_API_KEY>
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

function buildApiWikiRouter() {
  const router = express.Router();

  // ── Spec OpenAPI — PUBLIQUE (Grok / ChatGPT la fetche sans token) ─────────
  router.get("/openapi.json", (req, res) => {
    const base = process.env.SITE_URL || `${req.protocol}://${req.get("host")}`;
    res.json(buildOpenApiSpec(base));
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
