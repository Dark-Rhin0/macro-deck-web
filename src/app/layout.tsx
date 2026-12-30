import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Macro Deck Configurator",
  description: "Local configurator for Dhino macro decks.",
  icons: {
    icon: "/icon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}