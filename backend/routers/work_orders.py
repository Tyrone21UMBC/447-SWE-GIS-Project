from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, joinedload

from database import get_db
from models import User, WorkOrder
from schema import WorkOrderResponse
from security import require_admin

router = APIRouter(
    prefix="/work-orders",
    tags=["Work orders"]
)


def to_response(order: WorkOrder) -> WorkOrderResponse:
    return WorkOrderResponse(
        id=order.id,
        bmp_id=order.bmp_id,
        bmp_name=order.bmp_name,
        filename=order.filename,
        drive_url=order.drive_url,
        submitted_by=order.submitter.username if order.submitter else None,
        created_at=order.created_at,
        updated_at=order.updated_at,
    )


# The submitted reports, newest first. (Facilities Management asked for no Pending /
# In progress / Completed status on reports, so there is nothing to change on one.)
@router.get("", response_model=list[WorkOrderResponse])
def list_work_orders(
    limit: int = 500,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin)
):
    orders = (db.query(WorkOrder)
              .options(joinedload(WorkOrder.submitter))
              .order_by(WorkOrder.created_at.desc(), WorkOrder.id.desc())
              .limit(min(max(limit, 1), 500))
              .all())
    return [to_response(o) for o in orders]

