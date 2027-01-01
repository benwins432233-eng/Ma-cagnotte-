# Ma Cagnotte
1. Installer Node 22.13+, puis `npm install`.
2. Copier `.env.example` en `.env` et le remplir (clés dans le tableau de bord FedaPay, mode sandbox).
3. `npm start`.
4. Webhook FedaPay : `https://votre-domaine/webhook` (événements transaction.*), copier son secret.
5. Production : HTTPS, `FEDAPAY_ENV=live`, clés live, disque persistant (base SQLite `cagnotte.db`, à sauvegarder chaque jour).

Non inclus : retraits/distributions (à faire manuellement), emails, réinitialisation de mot de passe, graphiques.
