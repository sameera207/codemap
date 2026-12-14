class OrdersController < ApplicationController
  def create
    order = Order.create!(params[:order])
    Billing::Charge.for(order).call(order.total, idempotency_key: request.uuid)
    ::Billing::Charge::RETRIES
  end
end
