# Omni-Share Offline

Extension **Visual Studio Code** 100 % hors-ligne et sans routeur, conçue pour les salles de formation, laboratoires informatiques et environnements à connectivité restreinte.

**Site vitrine :** https://nars-ix.github.io/omni-share-V2/

---

## Présentation

**Omni-Share Offline** transforme chaque poste Visual Studio Code en nœud collaboratif local en proposant deux expériences distinctes :

### Expérience Participant (par défaut — minimaliste)
- **Partage pair-à-pair (1→1 et 1→N)** : transfert d'extraits sélectionnés, de fichiers individuels ou de dossiers complets (compressés à la volée) vers un destinataire ou l'ensemble des postes connectés.
- **Assistance de code éphémère (1↔1)** : ouverture du fichier actif chez un pair dans un tampon temporaire en mémoire pour corriger un problème en direct. Dès la fin de la session, l'onglet est fermé sans qu'aucune copie ne soit enregistrée sur le poste assistant.
- **Mode Diffusion en salle (Projecteur 1→N)** : diffusion synchronisée de l'éditeur actif en lecture seule sur tous les postes connectés pour un confort de lecture optimal et un zoom indépendant par poste, avec export optionnel du fichier en fin de séance.
- **Réseau Wi-Fi local sans routeur** : création en un clic d'un réseau Wi-Fi local WPA2 avec carte dédiée (SSID, mot de passe et QR Code hors-ligne).

### Console Enseignant (dédiée au Mode Professeur)
- Accessible uniquement après activation de l'Espace Professeur (mot de passe personnel haché en `scrypt`).
- **Pilotage du réseau de salle** (création/arrêt du point d'accès local et QR Code).
- **Diffusion de cours (1→N)** avec contrôle de l'autorisation de sauvegarde en fin de session.
- **Gestion des demandes de parole & délégation de contrôle** : accord temporaire du droit d'édition à un participant sur le code diffusé devant toute la classe, puis reprise de contrôle en un clic.
- **Gestion des travaux pratiques** : distribution groupée d'un dossier de TP, collecte automatisée des rendus et clôture centralisée.

---

## Réseau autonome multi-plateformes

| Environnement | Stratégie intégrée | Infrastructure requise |
| :--- | :--- | :--- |
| **Windows 10 / 11** | Point d'accès Wi-Fi Direct natif (WinRT SoftAP) + QR Code WPA2 | Aucune |
| **Linux (NetworkManager)** | Hotspot local natif via `nmcli` + QR Code WPA2 | Aucune |
| **macOS & postes sans Wi-Fi AP** | Partage mobile sans données cellulaires, Ethernet direct (`169.254.x.x`) ou connexion par IP | Aucune |

---

## Sécurité intégrée

- **Couche réseau** : point d'accès local chiffré **WPA2-PSK** (mot de passe aléatoire à 8 caractères).
- **Chiffrement applicatif bout-en-bout** : échange de clés **ECDH P-256** et chiffrement authentifié **AES-256-GCM** sur tous les transferts, assistances, diffusions et TP.
- **Contrôle d'accès** : jetons de transfert à usage unique, jeton de session classe authentifié, limitation anti-brute-force sur le PIN et hachage `scrypt` du mot de passe enseignant.
- **Protection des fichiers** : contrôle anti-Zip-Slip systématique avant toute extraction d'archive.

---

## Installation & Tests

```bash
git clone https://github.com/Nars-ix/omni-share-V2.git
cd omni-share-V2
npm install
npm test
npm run package
```

Installation hors-ligne depuis le package généré (disponible dans [GitHub Releases](https://github.com/Nars-ix/omni-share-V2/releases)) :
```bash
code --install-extension omni-share-offline.vsix
```

---

## Auteur

**Narcisse HOUNKPE** — Licence MIT
