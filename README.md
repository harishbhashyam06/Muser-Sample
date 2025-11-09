# MUSER Prototype (Tailwind + CRA)

A ready-to-run React project for your Spotify-powered MUSER prototype.

## Quick Start
1. Unzip and open the folder in VS Code.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Set your Spotify Client ID:
   - Open `src/App.jsx`
   - Replace `YOUR_SPOTIFY_CLIENT_ID` with your real ID from Spotify Developer Dashboard.
4. In the Spotify Dashboard, add this Redirect URI:
   ```
   http://localhost:3000/callback
   ```
5. Run:
   ```bash
   npm start
   ```

## Notes
- Styling uses TailwindCSS. The classes are already in the components.
- Analytics & history are stored locally in `localStorage` and can be exported to CSV.
