import { redirect } from "next/navigation";
import { isOpaqueToken } from "@/lib/auth/tokens";

// Just a navigation hint. Link previews never mutate state, and matching
// invitations are recovered from the verified email after Google login.
export default async function Invitation({searchParams}:{searchParams:Promise<{invite?:string}>}) {
  const { invite } = await searchParams;
  redirect(typeof invite === "string" && isOpaqueToken(invite) ? "/workspace?invite="+invite : "/workspace");
}
