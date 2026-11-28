from pwdlib import PasswordHash
from fastapi import Depends, HTTPException, status
from models import User
from auth import get_current_user
from roles import UserRoles


password_hash = PasswordHash.recommended()

def hash_password(password: str) -> str:
    return password_hash.hash(password)

def verify_password(password: str, hashed_password: str) -> bool:
    return password_hash.verify(password, hashed_password)

# Checked against when no account has the email, so a wrong email takes as long
# as a wrong password and response times don't reveal which emails exist
DUMMY_HASH = hash_password("no account has this password")

# Inspectors: new accounts start as visitors and can't file reports until an admin
# makes them staff
def require_staff(
        current_user: User = Depends(get_current_user)
        ):
    if current_user.role not in (UserRoles.STAFF, UserRoles.ADMIN):
        raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only Staff accounts can submit reports. Ask an admin for access."
                )
    return current_user

def require_admin(
        current_user: User = Depends(get_current_user)
        ):
    if current_user.role != UserRoles.ADMIN:
        raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Admin access required"
                )
    return current_user
