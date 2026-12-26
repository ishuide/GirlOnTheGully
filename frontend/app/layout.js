import "./globals.css";
import { AuthProvider } from "../components/AuthContext";
import Navbar from "../components/Navbar";
import AuthModal from "../components/AuthModal";
import PwaRegistrar from "../components/PwaRegistrar";

export const metadata = {
  title: "Krikbuzz Live — Gully to Stadium",
  description:
    "Night-Match Floodlight live cricket centre with sub-second ball stream, over predictions, moderated fan chat, and grounded AI stats.",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport = {
  themeColor: "#141210",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        <a href="#main-content" className="skip-link">
          Skip to live match content
        </a>
        <PwaRegistrar />
        <AuthProvider>
          <div className="app-shell">
            <Navbar />
            <main id="main-content" className="page-container">
              {children}
            </main>
          </div>
          <AuthModal />
        </AuthProvider>
      </body>
    </html>
  );
}
