# TRUEBOND — Invitations web et réclamation Mobile Money

Projet statique, responsive, sans framework, sans CDN. La page web utilise le même backend NestJS que l’application mobile.

## Parcours
1. Résolution de l’invitation et réponse unique.
2. Sur SUCCESS, lecture de `rewardClaim.claimId` et `rewardClaim.accessToken` retournés par le backend.
3. Consultation du statut et OTP d’identité, suivi de la rotation du jeton.
4. OTP du compte de réception camerounais.
5. Lecture des opérateurs éligibles auprès du serveur, confirmation explicite du montant, du compte et de l’opérateur.
6. POST d’autorisation unique, puis statut automatique toutes les 15 secondes lorsque la page est visible. Un résultat incertain ne déclenche jamais de renvoi automatique.
7. « Récompense versée » uniquement si le backend retourne claim PAID, payout SUCCEEDED et test COMPLETED.

Le test incorrect peut être en FAILURE ou REFUND_PENDING. Le web n’initie pas de remboursement et n’appelle jamais pawaPay directement. Aucun montant ou plafond opérateur n’est calculé dans le navigateur.

## Fichiers à intégrer dans le dépôt existant

- `index.html` : interface et écrans de réclamation
- `app.js` : invitation, résultat et accès à la réclamation
- `reward-claim.js` (nouveau) : logique OTP, confirmation et suivi
- `config.js` : URL API et mode OTP
- `_redirects` et `.well-known/assetlinks.json` : conservés à l’identique
- `tests/reward-claim.test.cjs` : tests Node simulés facultatifs, sans connexion réseau
- `README.md` : ce document

Ne pas remplacer le répertoire .git du dépôt. Copier uniquement les fichiers du projet. Le ZIP ne contient ni .git ni secrets ni node_modules.

## Configuration Render

Le projet peut rester un site statique Render. Le backend doit déjà exposer :

- GET /api/invitations/resolve
- POST /api/invitations/submit-answer
- POST /api/auth/dev-otp/channel
- POST /api/reward-claims/status
- POST /api/reward-claims/identity/request-otp
- POST /api/reward-claims/identity/verify-otp
- POST /api/reward-claims/destination/request-otp
- POST /api/reward-claims/destination/verify-otp
- POST /api/reward-claims/authorize

Conserver l'URL actuelle dans config.js. CORS_ORIGINS doit inclure précisément https://invitation-truebond.onrender.com, en plus des origines existantes. Les requêtes utilisent JSON, sans cookies. Tester aussi la connexion WebSocket à /socket.io/?EIO=4&transport=websocket (namespace /otp-dev). Le gateway existant authentifie avec channelToken et émet otp:ready puis otp:received. Le transport minimal embarqué utilise Engine.IO v4/Socket.IO, WebSocket uniquement, pas de CDN. Si le backend change de protocole ou de chemin, l'adapter. Si l'URL API change, adapter aussi connect-src dans la CSP de index.html.

IMPORTANT : le mode socket est le mode **de simulation Sandbox** de l'application existante. Le code visible dans le navigateur n'est PAS une preuve de possession réelle d'un téléphone. Pour une mise en production avec argent réel, il faut un transport OTP privé (SMS ou autre canal authentifié), adapter les DTO et endpoints côté backend, et retirer le canal de simulation et l'affichage des codes. Ne pas activer le mode de simulation pour des paiements réels.

## Reprise et sécurité

Le jeton de réclamation est conservé uniquement en sessionStorage de l'onglet, associé à une empreinte SHA-256 du lien d'invitation ; ni URL, ni stockage persistant localStorage, ni journal. Le jeton est remplacé après vérification d'identité. Aucun OTP n'est persisté. Le numéro affiché après reprise est masqué. Si le stockage est bloqué, le flux fonctionne en mémoire, mais ne peut pas reprendre après actualisation. La fermeture de l'onglet, un changement de navigateur ou l'expiration du jeton peuvent nécessiter une intervention du support : aucun endpoint sécurisé de récupération/renouvellement après fermeture n'a été confirmé. Ne jamais inventer un nouveau token ni réutiliser le token d'invitation comme token de réclamation. Les protections transactionnelles et les délais d'expiration restent sous la responsabilité du backend.

## Tests

Depuis la racine :

    node --check app.js
    node --check reward-claim.js
    node --test tests/reward-claim.test.cjs

Les tests utilisent un backend et un WebSocket fictifs. Ils ne créent aucun transfert réel.

Avant de mettre à disposition du client, ouvrir une invitation Sandbox neuve depuis un navigateur sans application, vérifier success et failure, les deux OTP, le choix de l'opérateur, un rafraîchissement en cours de versement et la confirmation finale. Vérifier également les logs Render (y compris CORS et WebSocket) sans copier les jetons ou les codes. Le déploiement et l'intégration réelle au backend n'ont pas été exécutés dans cet environnement.
