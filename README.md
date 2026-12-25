# ⚡ Omni-Share Offline (V2.3)

**Extension Visual Studio Code 100 % hors-ligne et sans routeur, pensée pour les salles de cours de programmation : partage 1→N, entraide éphémère, mode projecteur et espace Professeur.**

---

## 🎯 Pourquoi Omni-Share ?

En salle d'informatique ou en amphi, Internet est souvent absent ou coupé, il n'y a pas toujours de routeur dédié, et lire le code projeté au tableau quand on est myope (ou au fond de la salle) est vite pénible.

**Omni-Share Offline** répond à ces besoins concrets avec **une interface minimaliste pour l'étudiant** et **un tableau de bord dédié uniquement au professeur** :

---

### 🎒 Pour les étudiants (mode par défaut — simple & direct, 1 bouton en bas)
* **📤 Partager (1 → 1 ou 1 → Tous)** : clic droit sur une sélection de code, un fichier ou un dossier entier pour l'envoyer à un camarade ou à **toute la salle** sans Internet.
* **🤝 Correction en direct (Entraide éphémère)** : bloqué sur un bug ? Partagez votre fichier en direct à un camarade. Il s'ouvre chez lui dans un **onglet temporaire en mémoire**, ses corrections s'appliquent en temps réel sur **votre** fichier, puis dès que l'un ou l'autre coupe, **l'onglet disparaît chez lui sans jamais rien enregistrer sur son PC**.
* **📽️ Mode Projecteur (1 → N)** : diffuse le code actif en direct dans le VS Code de chaque étudiant (en lecture seule, chacun zoome confortablement à sa vue) — idéal quand le prof prend le PC d'un étudiant pour expliquer. À la fin, les étudiants peuvent **enregistrer le fichier** si le présentateur l'a autorisé.
* **📡 Wi-Fi de la salle sans routeur** : créez un réseau Wi-Fi local directement depuis VS Code (Windows WinRT SoftAP / Linux `nmcli` / repli universel smartphone sans data ou Ethernet direct) avec une carte épurée **Nom du Wi-Fi + Mot de passe + QR Code**.

### 👨‍🏫 Pour le professeur (Espace Professeur — tableau de bord dédié)
* Le **Tableau de bord Professeur** n'apparaît **que** lorsqu'on active l'Espace Professeur (protégé par un mot de passe personnel haché en `scrypt`).
* **📡 Wi-Fi de la salle** en 1 clic (SSID, mot de passe, QR Code).
* **📽️ Projecteur de cours (1 → toute la classe)** avec option d'enregistrement en fin de séance.
* **✋ Donner / Reprendre la main en direct** : un élève lève la main ou le prof le choisit → l'élève peut éditer le code projeté devant toute la classe pour montrer la solution, puis le prof reprend la main en 1 clic.
* **📝 Devoirs & TP** : distribuer un dossier de TP à toute la classe, collecter les copies automatiquement par nom d'élève et clôturer le TP.

---

## 🔒 Sécurité invisible mais solide sous le capot

L'interface reste épurée, sans jargon technique, tout en assurant une protection complète :
* **Wi-Fi local WPA2-PSK** (mot de passe aléatoire à 8 caractères).
* **Chiffrement bout-en-bout `ECDH P-256 + AES-256-GCM`** sur tous les transferts, corrections en direct, projections et TP.
* **Jetons de transfert à usage unique** + **protection anti-Zip-Slip** à l'extraction des dossiers `.zip`.
* **Anti-brute-force sur le PIN** (blocage temporaire après 5 essais erronés).
* **Session de classe authentifiée** + **mot de passe professeur haché en `scrypt`**.

---

## 🛠️ Installation & Tests

```bash
git clone https://github.com/Nars-ix/omni-share-V2.git
cd omni-share-V2
npm install
npm test
npm run package
```

Installation hors-ligne sur n'importe quel PC :
```bash
code --install-extension omni-share-offline.vsix
```

---

## 👤 Auteur

**Narcisse HOUNKPE** — Licence MIT
