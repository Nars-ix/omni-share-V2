# ⚡ Omni-Share Offline (V2.0)

**Extension Visual Studio Code pour le partage de fichiers, le Live Stream de code et la gestion de classe (Mode Professeur / Élève) sur réseau local, 100 % hors-ligne (sans Internet).**

---

## 🎯 Objectif du projet

Dans de nombreuses salles de cours, laboratoires ou environnements d'entreprise, l'accès à Internet est instable, restreint ou inexistant. Les outils cloud traditionnels (*VS Code Live Share*, *GitHub*, etc.) deviennent alors inutilisables.

**Omni-Share Offline** transforme chaque poste VS Code connecté au même réseau local (LAN / Wi-Fi local) en un nœud pair-à-pair autonome pour :
- Échanger instantanément des fichiers, dossiers ou extraits de code.
- Diffuser du code en direct (Live Stream) sans compte ni serveur distant.
- Piloter une salle de classe informatique (distribution de TP, collecte des travaux, levée de main, verrouillage de session).

---

## ✨ Fonctionnalités

### 🔹 V1 — Collaboration Pair-à-Pair (P2P)
* **Découverte automatique sur le LAN** : Détection zéro-configuration des postes via broadcast UDP (`port 41234`).
* **Sécurité par Code PIN** : Génération automatique d'un code PIN à 4 chiffres sur chaque machine pour autoriser les connexions entrantes.
* **Transfert de fichiers & dossiers** :
  * Envoi d'un fichier, d'un dossier complet (compressé à la volée en `.zip`) ou d'une sélection de code.
  * Validation en 2 étapes : demande d'acceptation affichée chez le destinataire avant le transfert effectif.
* **Live Stream de code** :
  * Diffusion en temps réel du contenu de l'éditeur actif dans un onglet temporaire chez le destinataire avec coloration syntaxique.
  * Mécanisme anti-rebond (debounce) et option d'extraction du code reçu.

### 🔹 V2 — Mode Classe : *Omni-Class* *(En cours de finalisation)*
* **Mode Professeur** : Activation protégée par code administrateur, annonce automatique sur le réseau local et tableau de bord dédié.
* **Mode Élève & Sandbox** : Connexion au cours via le PIN du professeur et création d'un espace de travail isolé (`~/Omni-Share-Sessions/Cours-du-...`) pour protéger les fichiers personnels de l'élève.
* **Contrôle de classe** : Verrouillage de l'attention des élèves, levée de main virtuelle et passage de main.
* **Gestion des TP / Devoirs** :
  * **Distribution** : Envoi groupé d'un dossier de TP compressé à toute la classe en un clic.
  * **Collecte** : Récupération automatisée des dossiers de travail de chaque élève dans `~/Omni-Share-Collected/`.
  * **Clôture** : Conservation ou suppression du TP sur les postes élèves.

---

## 🏗️ Architecture du projet

```text
omni-share-V2/
├── extension.js                 # Point d'entrée de l'extension & commandes VS Code
├── package.json                 # Manifeste de l'extension, commandes et menus contextuels
└── src/
    ├── core/
    │   ├── discovery.js         # Découverte des pairs sur le LAN par broadcast UDP
    │   ├── network.js           # Serveur HTTP Express local & routes API (V1 et V2)
    │   └── security.js          # Gestion des codes PIN et des pairs approuvés
    ├── v1/
    │   ├── fileTransfer.js      # Préparation, compression et envoi de fichiers/extraits
    │   └── liveShare.js         # Logique de streaming en temps réel côté émetteur
    └── v2/
        ├── classManager.js      # Gestion des rôles Professeur / Élève et interactions
        ├── dashboard.js         # Tableau de bord Webview pour le professeur
        ├── sessionManager.js    # Gestion des workspaces temporaires (Sandbox)
        └── tpManager.js         # Distribution, collecte et arrêt des TP
```

---

## 🛠️ Prérequis & Installation (Développement)

* **Node.js** (v18+ recommandé)
* **Visual Studio Code** (`^1.85.0`)

```bash
# Cloner le dépôt
git clone https://github.com/Nars-ix/omni-share-V2.git
cd omni-share-V2

# Installer les dépendances
npm install
```

Pour tester l'extension localement :
1. Ouvrir le dossier dans VS Code.
2. Appuyer sur `F5` pour lancer une fenêtre *Extension Development Host*.
3. Le serveur démarre automatiquement (port par défaut : `48763`) et l'état apparaît dans la barre de statut en bas à droite (`Omni: On | PIN: XXXX`).

---

## 🎮 Commandes principales

Accessibles depuis la palette de commandes (`Ctrl+Shift+P`), la barre de statut ou le clic droit :

| Commande | Description |
| :--- | :--- |
| `Omni-Share: Menu de gestion` | Menu principal (démarrer/arrêter serveur, voir les pairs, activer Mode Prof) |
| `Omni: Envoyer la sélection` | Envoyer un fichier, dossier ou extrait de code (clic droit) |
| `Omni: Démarrer Live Stream` | Lancer la diffusion en direct du fichier actif vers un pair |
| `Omni: Extraire le code reçu` | Insérer ou récupérer le dernier code reçu en stream |
| `Omni-Class: Activer Mode Professeur` | Passer l'instance en mode enseignant |
| `Omni-Class: Tableau de bord` | Ouvrir le panneau de contrôle de la classe |
| `Omni-Class: Lancer le TP` | Distribuer un dossier de TP aux élèves (clic droit sur un dossier) |
| `Omni-Class: Collecter les TP` | Récupérer les travaux de tous les élèves |
| `Omni-Class: Lever la main` | Signaler une question au professeur (Mode Élève) |

---

## 📦 Dépendances principales

* [`express`](https://expressjs.com/) — Serveur HTTP local embarqué
* [`axios`](https://axios-http.com/) — Requêtes HTTP entre pairs
* [`archiver`](https://www.archiverjs.com/) & [`adm-zip`](https://github.com/cthackers/adm-zip) — Compression et extraction `.zip` à la volée

---

## 👤 Auteur

**Narcisse HOUNKPE**
