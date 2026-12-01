import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import CartDrawer from "@/components/cart/CartDrawer";
import PageTitle from "@/components/layout/PageTitle";
import Providers from "@/app/providers";

const GOOGLE_TAG_ID = "G-SBD4K910T7";
const SITE_NAME = "OutlierFit";
const socialPreview = {
  url: "/social-preview.jpg?v=4",
  width: 1200,
  height: 630,
  alt: "OutlierFit, clothes for shorter men, alongside a model wearing a white long-sleeve shirt.",
};

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://outlierfit.shop"),
  title: SITE_NAME,
  description: "Clothes for shorter men",
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    locale: "en_US",
    // Next resolves "./" against the shared page, e.g. /products/13 keeps its own preview URL.
    url: "./",
    images: [{ ...socialPreview, type: "image/jpeg" }],
  },
  twitter: {
    card: "summary_large_image",
    images: [socialPreview],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <Script
          src={`https://www.googletagmanager.com/gtag/js?id=${GOOGLE_TAG_ID}`}
          strategy="afterInteractive"
        />
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', '${GOOGLE_TAG_ID}');
          `}
        </Script>
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        <Providers>
          <PageTitle />
          <Header />
          {children}
          <Footer />
          <CartDrawer />
        </Providers>
      </body>
    </html>
  );
}
