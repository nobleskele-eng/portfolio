import { Analytics } from "@vercel/analytics/next";
import type { Metadata, Viewport } from "next";
import { EB_Garamond } from "next/font/google";
import "./globals.css";

// Self-hosted with the site and preloaded, rather than a render-blocking
// stylesheet from Google's servers.
const garamond = EB_Garamond({
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
  variable: "--font-ink",
});

const TITLE = "stayvyxed";
const DESCRIPTION = "VFX, motion graphics, animation and code by vyx, kept in an ink landscape.";

// What a shared link shows. The picture is app/opengraph-image.jpg and the
// icons app/icon.svg and app/apple-icon.png, which Next adds by itself.
export const metadata: Metadata = {
  metadataBase: new URL("https://www.stayvyxed.com"),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/", siteName: TITLE, type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export const viewport: Viewport = { themeColor: "#efe3c9" };

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={garamond.variable}>
      <body>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
