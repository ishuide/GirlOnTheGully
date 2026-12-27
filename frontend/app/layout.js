import "./globals.css";
import { Syne, Work_Sans } from "next/font/google";
import { AuthProvider } from "../components/AuthContext";
import Navbar from "../components/Navbar";
import AuthModal from "../components/AuthModal";
import PwaRegistrar from "../components/PwaRegistrar";

const syne = Syne({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-syne",
  display: "swap",
});

const workSans = Work_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-work-sans",
  display: "swap",
});

export const metadata = {
  title: "Krikbuzz Live — Daylight Pavilion & Gully Cricket",
  description:
    "Sunlit live T20 and Indian gully cricket match centre with sub-second ball stream, 3D mohalla pitch replay, over predictions, moderated fan chat, and grounded AI stats.",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport = {
  themeColor: "#FAF7F0",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en" className={`${syne.variable} ${workSans.variable}`}>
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
