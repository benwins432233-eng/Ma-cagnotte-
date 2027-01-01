# Ma Cagnotte
1. Installer Node 22.13+, puis `npm install`.
2. Copier `.env.example` en `.env` et le remplir (clés dans le tableau de bord FedaPay, mode sandbox).
3. `npm start`.
4. Webhook FedaPay : `https://votre-domaine/webhook` (événements transaction.*), copier son secret.
5. Production : HTTPS, `FEDAPAY_ENV=live`, clés live, base TiDB Cloud (`DATABASE_URL`), à sauvegarder régulièrement.

Non inclus : retraits/distributions (à faire manuellement), emails, réinitialisation de mot de passe, graphiques.

Vercel : ajouter les variables de `.env.example` (dont `APP_URL` et `NODEJS_HELPERS=0`). Les tables sont créées au premier accès.
