"use client";

import { Button } from "@/components/ui/button";
import { useSignOut } from "@/lib/sign-out";

export function SignOutButton() {
  const signOut = useSignOut();
  return <Button onClick={() => void signOut()}>Sign out</Button>;
}
