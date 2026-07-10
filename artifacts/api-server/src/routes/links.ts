import { Router, type IRouter } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LINKS_FILE = path.resolve(__dirname, "../../assets/links.txt");

const router: IRouter = Router();

router.get("/links", (_req, res) => {
  try {
    const content = fs.readFileSync(LINKS_FILE, "utf-8");
    let links = content
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    const q = typeof _req.query.q === "string" ? _req.query.q.toLowerCase() : "";
    if (q) {
      links = links.filter((l) => l.toLowerCase().includes(q));
    }

    const total = links.length;
    const limit = Math.min(parseInt(String(_req.query.limit ?? "50"), 10) || 50, 200);
    const page = Math.max(parseInt(String(_req.query.page ?? "1"), 10) || 1, 1);
    const offset = (page - 1) * limit;
    const items = links.slice(offset, offset + limit);

    res.json({ items, total, page, limit });
  } catch (err) {
    res.status(500).json({ error: "Failed to read links file" });
  }
});

export default router;
