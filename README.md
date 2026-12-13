# Maison Fatou : boutique + tableau de bord

## Lancer en local
1. Installer Node.js 22 ou plus (la version LTS actuelle convient) : https://nodejs.org
2. Dans ce dossier : `npm install`
3. Démarrer avec votre mot de passe admin :
   - Mac / Linux : `ADMIN_PASSWORD="votre-mot-de-passe" npm start`
   - Windows (cmd) : `set ADMIN_PASSWORD=votre-mot-de-passe&& npm start`
4. Boutique : http://localhost:3000
   Tableau de bord : http://localhost:3000/admin (identifiant `admin`)

## Variables d'environnement
- ADMIN_PASSWORD : mot de passe du tableau de bord (à changer absolument)
- ADMIN_USER : identifiant (défaut : admin)
- SESSION_SECRET : longue chaîne aléatoire
- WHATSAPP : numéro format international sans + (ex. 22890000000), affiche un bouton WhatsApp après commande
- PORT : défaut 3000

## Données
- `data.db` : base SQLite (produits, commandes)
- `uploads/` : photos des produits
Sauvegardez ces deux éléments régulièrement.

## Mise en ligne
Hébergez sur un serveur Node avec disque persistant (VPS, Render avec disque, Railway avec volume).
Un hébergeur sans disque persistant perdrait la base et les photos à chaque redémarrage.
Utilisez toujours HTTPS en production.

## Structure
server.js (API + base) · public/index.html (boutique) · public/admin.html (tableau de bord) · public/style.css
