# FastCalc

A fast, clean, mobile-first work calculator designed for GitHub Pages hosting and mobile home-screen installation (PWA).

## Features

- **Quick Line Calculations**: Enter an amount, tap the single operator button to cycle between `×` (multiply), `%` (discount % off amount), and `−` (minus), then enter the second value.
- **Mobile Decimal Keyboard**: Uses `inputmode="decimal"` so the mobile numeric + decimal keypad opens immediately.
- **Double-Dot (`..`) Fast Entry**:
  - Type `..` in the first box to jump straight to the second box.
  - Type `..` in the second box to add a new line and focus its first box.
  - Type `..` in the bottom discount box to close the keyboard.
- **Live Subtotal & Reciprocal Discount Summary**:
  - Toggle the bottom discount button between `−` (flat amount off) and `%` (percentage discount).
  - Entering a flat amount shows the exact `%` discount given; entering a `%` shows the exact amount deducted.
- **Mobile Extras**: Auto-saved entries in `localStorage`, Light/Dark theme toggle, one-tap Copy Summary, Clear with Undo, and offline PWA support.

## Deploy on GitHub Pages (Free)

1. Create a new public repository on GitHub (for example, `fast-calculator`).
2. Push all files in this folder to the `main` branch.
3. On GitHub, go to **Settings → Pages**.
4. Under **Build and deployment → Source**, choose **Deploy from a branch**.
5. Select the `main` branch and `/ (root)` folder, then click **Save**.
6. Your calculator will be live at `https://<your-username>.github.io/<repo-name>/`.
7. Open that link on your phone and choose **Add to Home Screen** to use it like a native app (even offline).
