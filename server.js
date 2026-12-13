const express = require("express");
const session = require("express-session");
const multer = require("multer");
const bcrypt = require("bcryptjs");
const mysql = require("mysql2/promise");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

// ---------- Configuration (fichier .env ou variables d'environnement) ----------
const PORT = process.env.PORT || 3000;
const ADMIN_USER = process.env.ADMIN_USER || "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "changeme";
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const WHATSAPP = process.env.WHATSAPP || ""; // ex. 22890000000 (facultatif)
if (!process.env.ADMIN_PASSWORD) console.warn("⚠  Mot de passe admin par défaut (changeme). Définissez ADMIN_PASSWORD.");
const HASH = bcrypt.hashSync(ADMIN_PASSWORD, 10);

// ---------- Base de données MySQL ----------
const UPLOADS = path.join(__dirname, "uploads");
fs.mkdirSync(UPLOADS, { recursive: true });

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || "fatou_app",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "maison_fatou",
  allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY === "true", // ← nouvelle ligne
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true
});
// Dates en UTC (l'admin affiche « (UTC) »)
pool.pool.on("connection", c => c.query("SET time_zone = '+00:00'"));

// ---------- App ----------
const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "100kb" }));
app.use(session({
  secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: "auto", maxAge: 1000 * 60 * 60 * 8 }
}));
app.use("/uploads", express.static(UPLOADS));
app.use(express.static(path.join(__dirname, "public")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(12).toString("hex") + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype))
});
const removeImage = name => { if (name) fs.unlink(path.join(UPLOADS, path.basename(name)), () => {}); };
const auth = (req, res, next) => req.session.admin ? next() : res.status(401).json({ error: "Connexion requise" });
// Express 4 ne capte pas les erreurs des fonctions async : ce petit outil les envoie au gestionnaire d'erreurs
const wrap = fn => (req, res, next) => fn(req, res, next).catch(next);

// ---------- API publique ----------
app.get("/api/config", (req, res) => res.json({ whatsapp: WHATSAPP }));

app.get("/api/products", wrap(async (req, res) => {
  const [rows] = await pool.query(
    "SELECT id,name,gender,category,price,sizes,image,is_new FROM products WHERE active=1 ORDER BY id DESC");
  res.json(rows);
}));

app.post("/api/orders", wrap(async (req, res) => {
  const { name, phone, address, items } = req.body || {};
  if (!name || !phone || !Array.isArray(items) || !items.length || items.length > 50)
    return res.status(400).json({ error: "Nom, téléphone et panier sont obligatoires." });

  // 1) Vérifier chaque article et calculer le total (le prix vient toujours de la base)
  let total = 0; const lines = [];
  for (const it of items) {
    const [rows] = await pool.execute("SELECT id,name,price FROM products WHERE id=? AND active=1", [parseInt(it.id) || 0]);
    const p = rows[0];
    const q = Math.min(20, Math.max(1, parseInt(it.q) || 1));
    if (!p || p.price <= 0) return res.status(400).json({ error: "Un article du panier n'est plus disponible." });
    lines.push({ id: p.id, name: p.name, size: String(it.size || "").slice(0, 10), q, price: p.price });
    total += p.price * q;
  }

  // 2) Enregistrer la commande et ses lignes en une seule transaction
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.execute(
      "INSERT INTO orders(name,phone,address,total) VALUES(?,?,?,?)",
      [String(name).slice(0, 100), String(phone).slice(0, 30), String(address || "").slice(0, 300), total]);
    for (const l of lines) {
      await conn.execute(
        "INSERT INTO order_items(order_id,product_id,name,size,quantity,unit_price) VALUES(?,?,?,?,?,?)",
        [r.insertId, l.id, l.name, l.size, l.q, l.price]);
    }
    await conn.commit();
    res.json({ id: r.insertId, total });
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}));

// ---------- Connexion admin ----------
const tries = new Map();
app.post("/api/login", (req, res) => {
  const t = tries.get(req.ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 15 * 60 * 1000) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ error: "Trop d'essais. Réessayez dans 15 minutes." });
  const { user, password } = req.body || {};
  if (user === ADMIN_USER && bcrypt.compareSync(String(password || ""), HASH)) {
    tries.delete(req.ip); req.session.admin = true; return res.json({ ok: true });
  }
  t.n++; tries.set(req.ip, t);
  res.status(401).json({ error: "Identifiants incorrects." });
});
app.post("/api/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get("/api/me", (req, res) => res.json({ admin: !!req.session.admin }));

// ---------- API admin : produits ----------
const fields = b => ({
  name: String(b.name || "").trim().slice(0, 100),
  gender: b.gender === "homme" ? "homme" : "femme",
  category: String(b.category || "").trim().slice(0, 40),
  price: Math.max(0, parseInt(b.price) || 0),
  sizes: String(b.sizes || "").split(",").map(s => s.trim().toUpperCase()).filter(Boolean).join(","),
  is_new: b.is_new === "1" ? 1 : 0,
  active: b.active === "0" ? 0 : 1
});

app.get("/api/admin/products", auth, wrap(async (req, res) => {
  const [rows] = await pool.query("SELECT * FROM products ORDER BY id DESC");
  res.json(rows);
}));

app.post("/api/admin/products", auth, upload.single("image"), wrap(async (req, res) => {
  const f = fields(req.body);
  if (!f.name) return res.status(400).json({ error: "Le nom est obligatoire." });
  if (f.price <= 0) return res.status(400).json({ error: "Le prix est obligatoire." });
  const [r] = await pool.execute(
    "INSERT INTO products(name,gender,category,price,sizes,image,is_new,active) VALUES(?,?,?,?,?,?,?,?)",
    [f.name, f.gender, f.category, f.price, f.sizes, req.file ? req.file.filename : null, f.is_new, f.active]);
  res.json({ id: r.insertId });
}));

app.put("/api/admin/products/:id", auth, upload.single("image"), wrap(async (req, res) => {
  const [rows] = await pool.execute("SELECT * FROM products WHERE id=?", [req.params.id]);
  const old = rows[0];
  if (!old) return res.status(404).json({ error: "Produit introuvable." });
  const f = fields(req.body);
  if (!f.name) return res.status(400).json({ error: "Le nom est obligatoire." });
  if (f.price <= 0) return res.status(400).json({ error: "Le prix est obligatoire." });
  let image = old.image;
  if (req.file) { removeImage(old.image); image = req.file.filename; }
  await pool.execute(
    "UPDATE products SET name=?,gender=?,category=?,price=?,sizes=?,image=?,is_new=?,active=? WHERE id=?",
    [f.name, f.gender, f.category, f.price, f.sizes, image, f.is_new, f.active, old.id]);
  res.json({ ok: true });
}));

app.delete("/api/admin/products/:id", auth, wrap(async (req, res) => {
  const [rows] = await pool.execute("SELECT image FROM products WHERE id=?", [req.params.id]);
  if (rows[0]) {
    removeImage(rows[0].image);
    await pool.execute("DELETE FROM products WHERE id=?", [req.params.id]);
  }
  res.json({ ok: true });
}));

// ---------- API admin : commandes ----------
app.get("/api/admin/orders", auth, wrap(async (req, res) => {
  const [orders] = await pool.query("SELECT * FROM orders ORDER BY id DESC LIMIT 200");
  if (!orders.length) return res.json([]);
  const [items] = await pool.query(
    "SELECT order_id,name,size,quantity AS q FROM order_items WHERE order_id IN (?) ORDER BY id",
    [orders.map(o => o.id)]);
  res.json(orders.map(o => ({ ...o, items: items.filter(i => i.order_id === o.id) })));
}));

app.patch("/api/admin/orders/:id", auth, wrap(async (req, res) => {
  const s = req.body && req.body.status;
  if (!["nouvelle", "confirmee", "livree", "annulee"].includes(s)) return res.status(400).json({ error: "Statut invalide." });
  await pool.execute("UPDATE orders SET status=? WHERE id=?", [s, req.params.id]);
  res.json({ ok: true });
}));

// Erreurs
app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") return res.status(400).json({ error: "Image trop lourde (5 Mo max)." });
  if (err.sqlMessage || err.code === "ECONNREFUSED") {
    console.error("Erreur base de données :", err.sqlMessage || err.message);
    return res.status(500).json({ error: "Erreur de base de données." });
  }
  res.status(400).json({ error: "Requête invalide." });
});

// ---------- Démarrage : on vérifie d'abord la connexion MySQL ----------
pool.query("SELECT 1").then(() => {
  app.listen(PORT, () => console.log(`Maison Fatou : http://localhost:${PORT}  |  Admin : http://localhost:${PORT}/admin`));
}).catch(err => {
  console.error("Impossible de se connecter à MySQL :", err.message);
  console.error("Vérifiez que MySQL tourne, que schema.sql a été exécuté et que .env est correct.");
  process.exit(1);
});
