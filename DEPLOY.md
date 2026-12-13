# Putting ClassApp online

Photos are shrunk on the phone before upload (max 1600 px, ~300 KB). Limits: 10 MB per photo/file, 50 MB per video.

The app installs from the browser onto the home screen (iPhone and Android), with no store.
On Render there are two free services, described in `render.yaml`:
- **classapp**: the app (static site, always on)
- **classapp-server**: the server with data, files and logins

## 1. Database: MongoDB Atlas (free)
1. Create an account at https://www.mongodb.com/atlas and an **M0** (free) cluster.
2. *Database Access* → create a user with a password.
3. *Network Access* → *Allow access from anywhere* (`0.0.0.0/0`), needed for Render.
4. *Connect* → *Drivers* → copy the `mongodb+srv://...` string (with the password in place of `<db_password>`): that's `MONGO_URL`.

## 2. Files: Cloudinary (free, no card)
Photos, PDFs and videos are stored here (about 25 GB a month free, split between space and traffic); everything else stays on Atlas.
1. Create an account at https://cloudinary.com (free plan).
2. *Settings* → *Security* → turn on **Allow delivery of PDF and ZIP files** and save (otherwise PDFs don't open).
3. *Settings* → *API Keys* (or the Dashboard): copy the **API environment variable**, the one that starts with `cloudinary://`: that's `CLOUDINARY_URL`.

Without `CLOUDINARY_URL` the app still works, but files go into the database (only ~512 MB).

## 3. Code on GitHub
Push this folder to the `Squaletto10/ClassApp` repository.

## 4. Render (free)
1. Sign in to https://render.com with your GitHub account.
2. *New* → *Blueprint* → choose `ClassApp`. Render reads `render.yaml` and creates both services.
3. It asks for the secret values:
   - `MONGO_URL` → the Atlas string
   - `ADMIN_CODE` → the representatives' code (keep it private: whoever has it becomes admin)
   - `CLOUDINARY_URL` → the `cloudinary://...` value
4. At the end the app is at an address like `https://classapp.onrender.com`.

Note: on the free plan the server goes to sleep after 15 minutes without use; the first open afterwards takes about a minute.

## 5. Installing it on phones
- **iPhone**: open the address in **Safari** → Share → *Add to Home Screen*.
- **Android**: open it in **Chrome** → menu ⋮ → *Install app*.
The app itself shows these instructions on the sign-in screen.

## First use
1. The two representatives sign up with the `ADMIN_CODE`.
2. The first one creates the class (name, school…).
3. Admin panel → **Class code** → *Share* with classmates, who sign up with that code.

## Local backend tests
```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
pytest -q
```
