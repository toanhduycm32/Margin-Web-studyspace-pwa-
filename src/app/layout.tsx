import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./fonts.css";
import "./quiz-toast.css";
import QuizNotice from "./quiz-notice";

export const metadata: Metadata = {
  title: "Margin",
  description: "Đọc tài liệu, hiểu kiến thức, luyện trắc nghiệm bằng tiếng Việt.",
  applicationName: "Margin",
  appleWebApp: { capable: true, title: "Margin", statusBarStyle: "default" },
  icons: { icon: "/icon.svg", apple: "/apple-touch-icon.png" },
};

export const viewport: Viewport = {
  width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#f6f5f0",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="vi"><body>{children}<QuizNotice/></body></html>;
}
