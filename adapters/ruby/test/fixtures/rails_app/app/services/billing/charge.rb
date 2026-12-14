module Billing
  class Charge
    RETRIES = 3

    def self.for(order)
      new(order)
    end

    def initialize(order, gateway: Gateway.new)
      @order = order
      @gateway = gateway
    end

    def call(amount, currency = "USD", *rest, idempotency_key:, retries: RETRIES, **opts, &block)
      Account.find(@order.customer_id)
      @gateway.charge(amount)
    end

    private def secret; end

    private

    def hidden; end
  end
end
